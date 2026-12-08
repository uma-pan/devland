#!/usr/bin/env python3
"""
Build real-world Modern Japan 2026 static assets for Devland from official MLIT KSJ open data:
  - A16-20 (2020 Census DID - 966 cities/towns, real urban footprints & census density)
  - A29-19 / A29-11 (All 47 prefectures real legal Japanese zoning polygons)
  - N02-25 (2025 Nationwide Railways & Stations - real alignments)
  - N06-25 (2025 Nationwide Expressways & ICs/JCTs - real alignments)
  - N10-24 (2024 Nationwide 1-digit & 2-digit National Routes R1..R58 - real alignments)

Outputs:
  - data/modern-japan-landuse.bin.gz  (compact binary 250m LCC grid)
  - data/modern-japan-infra.json.gz   (real curved alignments, stations, ICs, R1-R58, transit lines, DID hubs)
"""
import os
import re
import io
import math
import json
import gzip
import time
import struct
import zipfile
import collections
import numpy as np
import shapefile
from shapely.geometry import shape, LineString
from shapely import contains_xy

SCRATCH = '/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/dca38c6e-141d-40d5-921b-66f2bb78c4d3/scratch/ksj'
OUT_DIR = '/home/antigravity/uma-pan/devland/data'
os.makedirs(OUT_DIR, exist_ok=True)

# Exact LCC projection constants matching js/geo.js
DEG = math.pi / 180.0
RAD = 180.0 / math.pi
EARTH_R_KM = 6371.0088
LCC_LON0 = 138.0 * DEG
LCC_LAT0 = 36.0 * DEG
LCC_PHI1 = 30.0 * DEG
LCC_PHI2 = 42.0 * DEG
LCC_N = math.log(math.cos(LCC_PHI1) / math.cos(LCC_PHI2)) / math.log(
    math.tan(math.pi / 4 + LCC_PHI2 / 2) / math.tan(math.pi / 4 + LCC_PHI1 / 2)
)
LCC_RF = EARTH_R_KM * (math.cos(LCC_PHI1) * (math.tan(math.pi / 4 + LCC_PHI1 / 2) ** LCC_N)) / LCC_N
LCC_RHO0 = LCC_RF / (math.tan(math.pi / 4 + LCC_LAT0 / 2) ** LCC_N)
LCC_INV_N = 1.0 / LCC_N
CELL_KM = 0.25

# Japan nationwide bounds (matching js/config/regions.js)
JP_WEST, JP_EAST, JP_SOUTH, JP_NORTH = 122.9, 145.9, 24.0, 45.6

ZONES = ['R_LOW', 'R_HIGH', 'C_LOW', 'C_HIGH', 'O_HIGH', 'I_LIGHT', 'I_HEAVY', 'A']
ZONE_IDX = {z: i for i, z in enumerate(ZONES)}


def to_xy(lon, lat):
    phi = max(-80.0, min(80.0, lat)) * DEG
    rho = LCC_RF / (math.tan(math.pi / 4 + phi * 0.5) ** LCC_N)
    theta = LCC_N * (lon * DEG - LCC_LON0)
    return rho * math.sin(theta), LCC_RHO0 - rho * math.cos(theta)


def to_ll_arr(xs, ys):
    dy = LCC_RHO0 - ys
    rho = np.hypot(xs, dy)
    theta = np.arctan2(xs, dy)
    lons = (LCC_LON0 + theta * LCC_INV_N) * RAD
    lats = (2.0 * np.arctan((LCC_RF / np.maximum(rho, 1e-9)) ** LCC_INV_N) - math.pi / 2) * RAD
    return lons, lats


def to_ll(x, y):
    dy = LCC_RHO0 - y
    rho = math.hypot(x, dy)
    if rho < 1e-9:
        return 138.0, 90.0
    theta = math.atan2(x, dy)
    lon = (LCC_LON0 + theta * LCC_INV_N) * RAD
    lat = (2.0 * math.atan((LCC_RF / rho) ** LCC_INV_N) - math.pi / 2) * RAD
    return lon, lat


def ll_to_grid(lon, lat):
    x, y = to_xy(lon, lat)
    return math.floor(x / CELL_KM), math.floor(y / CELL_KM)


def in_japan(lon, lat):
    return JP_WEST <= lon <= JP_EAST and JP_SOUTH <= lat <= JP_NORTH


def dp_simplify_ll(pts, tol_km=0.25):
    """Douglas-Peucker simplification in LCC km coordinates, preserving endpoints."""
    if len(pts) <= 2:
        return pts
    xy = [to_xy(p[0], p[1]) for p in pts]
    keep = [False] * len(pts)
    keep[0] = True
    keep[-1] = True
    tol2 = tol_km * tol_km
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = xy[a]
        bx, by = xy[b]
        vx, vy = bx - ax, by - ay
        vlen2 = vx * vx + vy * vy
        max_d2 = -1.0
        idx = -1
        for i in range(a + 1, b):
            px, py = xy[i]
            if vlen2 < 1e-12:
                d2 = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = ((px - ax) * vx + (py - ay) * vy) / vlen2
                if t < 0.0:
                    t = 0.0
                elif t > 1.0:
                    t = 1.0
                dx = px - (ax + vx * t)
                dy = py - (ay + vy * t)
                d2 = dx * dx + dy * dy
            if d2 > max_d2:
                max_d2 = d2
                idx = i
        if max_d2 > tol2 and idx >= 0:
            keep[idx] = True
            stack.append((a, idx))
            stack.append((idx, b))
    return [pts[i] for i, k in enumerate(keep) if k]


def path_len_km(pts):
    tot = 0.0
    if len(pts) < 2:
        return 0.0
    px, py = to_xy(pts[0][0], pts[0][1])
    for lon, lat in pts[1:]:
        nx, ny = to_xy(lon, lat)
        tot += math.hypot(nx - px, ny - py)
        px, py = nx, ny
    return tot


def round_ll(pt):
    return [round(pt[0], 4), round(pt[1], 4)]


def rasterize_polygon_to_grid(geom):
    """Return arrays (gx, gy) of all 250m LCC cell centers inside shapely polygon geom."""
    minx, miny, maxx, maxy = geom.bounds
    if maxx < JP_WEST or minx > JP_EAST or maxy < JP_SOUTH or miny > JP_NORTH:
        return np.empty(0, dtype=np.int32), np.empty(0, dtype=np.int32)
    # Transform 4 corners + midpoints to LCC XY range
    corners = [
        to_xy(minx, miny), to_xy(maxx, miny), to_xy(maxx, maxy), to_xy(minx, maxy),
        to_xy((minx + maxx) * 0.5, miny), to_xy((minx + maxx) * 0.5, maxy),
    ]
    xs_c = [c[0] for c in corners]
    ys_c = [c[1] for c in corners]
    gx0 = math.floor(min(xs_c) / CELL_KM)
    gx1 = math.floor(max(xs_c) / CELL_KM)
    gy0 = math.floor(min(ys_c) / CELL_KM)
    gy1 = math.floor(max(ys_c) / CELL_KM)
    if gx1 < gx0 or gy1 < gy0:
        return np.empty(0, dtype=np.int32), np.empty(0, dtype=np.int32)
    # Chunk large bounding boxes to keep RAM low
    gxs = np.arange(gx0, gx1 + 1, dtype=np.int32)
    gys = np.arange(gy0, gy1 + 1, dtype=np.int32)
    XX, YY = np.meshgrid(gxs, gys)
    flat_gx = XX.ravel()
    flat_gy = YY.ravel()
    cx = (flat_gx.astype(np.float64) + 0.5) * CELL_KM
    cy = (flat_gy.astype(np.float64) + 0.5) * CELL_KM
    lons, lats = to_ll_arr(cx, cy)
    # Fast bbox reject before polygon test
    mask_bb = (lons >= minx) & (lons <= maxx) & (lats >= miny) & (lats <= maxy)
    if not np.any(mask_bb):
        return np.empty(0, dtype=np.int32), np.empty(0, dtype=np.int32)
    idx_bb = np.nonzero(mask_bb)[0]
    inside = contains_xy(geom, lons[idx_bb], lats[idx_bb])
    hit = idx_bb[inside]
    return flat_gx[hit], flat_gy[hit]


# ==============================================================================
# PART 1: REAL LAND USE (A16-20 DID + A29 ALL 47 PREFECTURES + AGRI PLAINS)
# ==============================================================================
def build_landuse():
    t0 = time.time()
    print('[1/4] Rasterizing A16-20 DID (966 cities/towns)...')
    did_cells = {}  # (gx, gy) -> (dens, pop_tier)
    did_cities = []  # major DID urban clusters for civic services & road access

    with zipfile.ZipFile(f'{SCRATCH}/A16-20.zip') as zf:
        did_data = json.loads(zf.read('A16-20_00_DID.geojson'))

    city_agg = {}  # cityCode -> { name, pop, area, wx, wy, cells }
    for feat in did_data['features']:
        p = feat['properties']
        pop = float(p.get('A16_005') or 0)
        area = float(p.get('A16_006') or 0)
        if pop < 1000 or area <= 0:
            continue
        dens = pop / area  # people per km^2 (typical 4000..25000)
        geom = shape(feat['geometry'])
        gxs, gys = rasterize_polygon_to_grid(geom)
        if len(gxs) == 0:
            continue
        for gx, gy in zip(gxs.tolist(), gys.tolist()):
            prev = did_cells.get((gx, gy))
            if prev is None or dens > prev:
                did_cells[(gx, gy)] = dens

        code = str(p.get('A16_002') or '')
        cname = str(p.get('A16_003') or '')
        c = geom.centroid
        if in_japan(c.x, c.y):
            rec = city_agg.get(code)
            if not rec:
                rec = {'code': code, 'name': cname, 'pop': 0.0, 'area': 0.0, 'wlon': 0.0, 'wlat': 0.0, 'cells': 0}
                city_agg[code] = rec
            rec['pop'] += pop
            rec['area'] += area
            rec['wlon'] += c.x * pop
            rec['wlat'] += c.y * pop
            rec['cells'] += len(gxs)

    for rec in city_agg.values():
        if rec['pop'] >= 15000:
            did_cities.append({
                'name': rec['name'],
                'lon': round(rec['wlon'] / rec['pop'], 4),
                'lat': round(rec['wlat'] / rec['pop'], 4),
                'pop': int(round(rec['pop'])),
                'rKm': round(math.sqrt(max(0.5, rec['area']) / math.pi), 2),
            })
    did_cities.sort(key=lambda c: -c['pop'])
    print(f'  A16-20 DID done in {time.time()-t0:.1f}s: {len(did_cells):,} cells, {len(city_agg)} cities ({len(did_cities)} >=15k pop)')

    print('[2/4] Rasterizing A29 real zoning (all 47 prefectures)...')
    t1 = time.time()
    # cell_zone[(gx, gy)] = (zoneIdx, priority, far)
    # Priority: O_HIGH(6) > C_HIGH(5) > I_HEAVY(4) > I_LIGHT(3) > R_HIGH(3) > C_LOW(2) > R_LOW(1)
    ZONE_PRIO = {'O_HIGH': 6, 'C_HIGH': 5, 'I_HEAVY': 4, 'I_LIGHT': 3, 'R_HIGH': 3, 'C_LOW': 2, 'R_LOW': 1, 'A': 0}
    a29_cells = {}  # (gx, gy) -> (zoneIdx, prio, far)

    def map_a29_code(code, far, in_did_dens):
        if code in (1, 2, 21):
            return 'R_LOW'
        if code in (3, 4):
            return 'R_HIGH'
        if code in (5, 6, 7):
            # 日本の第一種/第二種住居・準住居：超高密都心(11,000人/km2超)のみ中高層、その他は本来の住居地域(C_LOW)
            if in_did_dens >= 11000 or far >= 400:
                return 'R_HIGH'
            return 'C_LOW'
        if code == 8:
            return 'C_HIGH'
        if code == 9:
            return 'O_HIGH' if (far >= 400 or in_did_dens >= 5500) else 'C_HIGH'
        if code == 10:
            return 'I_LIGHT'
        if code in (11, 12):
            return 'I_HEAVY'
        return None

    # Build coarse 1.5km (6-cell) DID proximity mask so coastal industrial belts right beside cities are kept
    did_near = set()
    for (gx, gy) in did_cells.keys():
        bx, by = gx >> 2, gy >> 2
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                did_near.add((bx + dx, by + dy))

    a29_dir = f'{SCRATCH}/a29'
    total_polys = 0
    for pref in range(1, 48):
        zpath = f'{a29_dir}/{pref:02d}.zip'
        with zipfile.ZipFile(zpath) as zf:
            names = zf.namelist()
            gjs = sorted(n for n in names if n.endswith('.geojson'))
            if gjs:
                for gj in gjs:
                    data = json.loads(zf.read(gj))
                    for feat in data['features']:
                        p = feat['properties']
                        code = int(p.get('A29_004') or 0)
                        far = int(p.get('A29_007') or 200)
                        if code not in (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 21):
                            continue
                        if not feat.get('geometry'):
                            continue
                        geom = shape(feat['geometry'])
                        if geom.is_empty:
                            continue
                        total_polys += 1
                        gxs, gys = rasterize_polygon_to_grid(geom)
                        for gx, gy in zip(gxs.tolist(), gys.tolist()):
                            dens = did_cells.get((gx, gy), 0.0)
                            zname = map_a29_code(code, far, dens)
                            if not zname:
                                continue
                            if dens <= 0:
                                if zname in ('R_LOW', 'C_LOW', 'R_HIGH'):
                                    continue
                                if (gx >> 2, gy >> 2) not in did_near:
                                    continue
                            zidx = ZONE_IDX[zname]
                            pr = ZONE_PRIO[zname]
                            prev = a29_cells.get((gx, gy))
                            if prev is None or pr > prev[1] or (pr == prev[1] and far > prev[2]):
                                a29_cells[(gx, gy)] = (zidx, pr, far)
            else:
                shps = sorted(n for n in names if n.endswith('.shp'))
                for sn in shps:
                    dbf = sn[:-4] + '.dbf'
                    sf = shapefile.Reader(shp=io.BytesIO(zf.read(sn)), dbf=io.BytesIO(zf.read(dbf)), encoding='cp932')
                    fnames = [f[0].split('\x00')[0] for f in sf.fields[1:]]
                    i_code = fnames.index('A29_004') if 'A29_004' in fnames else 3
                    i_far = fnames.index('A29_007') if 'A29_007' in fnames else 6
                    for sr in sf.iterShapeRecords():
                        rec = sr.record
                        try:
                            code = int(rec[i_code] or 0)
                            far = int(rec[i_far] or 200)
                        except Exception:
                            continue
                        if code not in (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 21):
                            continue
                        geom = shape(sr.shape.__geo_interface__)
                        if geom.is_empty:
                            continue
                        total_polys += 1
                        gxs, gys = rasterize_polygon_to_grid(geom)
                        for gx, gy in zip(gxs.tolist(), gys.tolist()):
                            dens = did_cells.get((gx, gy), 0.0)
                            zname = map_a29_code(code, far, dens)
                            if not zname:
                                continue
                            if dens <= 0:
                                if zname in ('R_LOW', 'C_LOW', 'R_HIGH'):
                                    continue
                                if (gx >> 2, gy >> 2) not in did_near:
                                    continue
                            zidx = ZONE_IDX[zname]
                            pr = ZONE_PRIO[zname]
                            prev = a29_cells.get((gx, gy))
                            if prev is None or pr > prev[1] or (pr == prev[1] and far > prev[2]):
                                a29_cells[(gx, gy)] = (zidx, pr, far)

    print(f'  A29 47-pref done in {time.time()-t1:.1f}s: {total_polys:,} polys -> {len(a29_cells):,} cells')

    # Merge DID + A29 into final cell table: (gx, gy) -> (zoneIdx, devQ)
    final_cells = {}
    z_counts = collections.Counter()

    # First: all DID cells (100% of all 969 DID cities/towns!)
    for (gx, gy), dens in did_cells.items():
        a29 = a29_cells.get((gx, gy))
        if a29 is not None:
            zidx, _, far = a29
        else:
            zidx = ZONE_IDX['R_HIGH'] if dens >= 8500 else ZONE_IDX['R_LOW']
            far = 200
        # Real census density -> dev (0.42..0.88)
        d_norm = min(1.0, max(0.0, (dens - 3500.0) / 15500.0))
        dev = 0.44 + 0.42 * math.sqrt(d_norm)
        if zidx in (ZONE_IDX['O_HIGH'], ZONE_IDX['C_HIGH']):
            dev = min(0.90, dev + 0.06)
        dev_q = max(0, min(31, int(round((dev - 0.20) / 0.72 * 31))))
        final_cells[(gx, gy)] = (zidx, dev_q)
        z_counts[ZONES[zidx]] += 1

    # Second: non-DID A29 coastal/suburban commercial/office/industrial near DIDs
    for (gx, gy), (zidx, _, far) in a29_cells.items():
        if (gx, gy) in final_cells:
            continue
        if zidx in (ZONE_IDX['O_HIGH'], ZONE_IDX['C_HIGH'], ZONE_IDX['I_HEAVY'], ZONE_IDX['I_LIGHT']):
            dev = 0.56 if zidx in (ZONE_IDX['O_HIGH'], ZONE_IDX['C_HIGH']) else 0.50
            dev_q = max(0, min(31, int(round((dev - 0.20) / 0.72 * 31))))
            final_cells[(gx, gy)] = (zidx, dev_q)
            z_counts[ZONES[zidx]] += 1

    # Third: major agricultural plains (A) across Japan (avoiding any urban cell)
    AGRI_PLAINS = [
        (141.72, 43.22, 10),  # 石狩・空知平野
        (143.12, 42.98, 10),  # 十勝平野
        (140.48, 40.68, 7),   # 津軽平野
        (140.98, 38.45, 8),   # 仙台平野
        (139.92, 38.88, 7),   # 庄内平野
        (138.98, 37.75, 9),   # 越後平野
        (139.95, 36.28, 10),  # 関東北部平野
        (140.35, 35.82, 8),   # 利根川下流・千葉北部
        (136.68, 35.22, 7),   # 濃尾平野西部
        (136.12, 35.12, 7),   # 近江盆地
        (133.85, 34.60, 6),   # 岡山平野
        (133.92, 34.26, 6),   # 讃岐平野
        (130.40, 33.24, 8),   # 筑紫平野
        (130.68, 32.68, 7),   # 熊本平野
    ]
    for lon, lat, r in AGRI_PLAINS:
        gx0, gy0 = ll_to_grid(lon, lat)
        for dx in range(-r, r + 1):
            for dy in range(-r, r + 1):
                if dx * dx + dy * dy > r * r:
                    continue
                gx, gy = gx0 + dx, gy0 + dy
                if (gx, gy) in final_cells:
                    continue
                # Deterministic sparse checkerboard-ish pattern (70%)
                h = ((gx * 374761393 + gy * 668265263) ^ 0x5BF03635) & 0xFFFFFFFF
                if (h % 10) < 3:
                    continue
                dev_q = 22
                final_cells[(gx, gy)] = (ZONE_IDX['A'], dev_q)
                z_counts['A'] += 1

    # Estimate raw population before equilibrium calibration
    MAX_POP = {'R_LOW': 480, 'R_HIGH': 2400, 'C_LOW': 1050, 'C_HIGH': 520, 'O_HIGH': 380, 'I_LIGHT': 380, 'I_HEAVY': 0, 'A': 20}
    est_pop = 0.0
    for (zidx, dev_q) in final_cells.values():
        dev = 0.20 + (dev_q / 31.0) * 0.72
        est_pop += MAX_POP[ZONES[zidx]] * dev
    print(f'  Total landuse cells: {len(final_cells):,}, est_pop={est_pop/1e8:.3f}億, zones={dict(z_counts)}')

    # Write compact binary MJLU v1 sorted by (gy, gx)
    items = sorted(final_cells.items(), key=lambda kv: (kv[0][1], kv[0][0]))
    n = len(items)
    gx_arr = np.array([k[0] for k, _ in items], dtype='<i2')
    gy_arr = np.array([k[1] for k, _ in items], dtype='<i2')
    pk_arr = np.array([((v[1] & 0x1F) << 3) | (v[0] & 0x07) for _, v in items], dtype='<u1')

    buf = io.BytesIO()
    buf.write(b'MJLU')
    buf.write(struct.pack('<HI', 1, n))
    buf.write(gx_arr.tobytes())
    buf.write(gy_arr.tobytes())
    buf.write(pk_arr.tobytes())
    raw_bytes = buf.getvalue()
    out_path = f'{OUT_DIR}/modern-japan-landuse.bin.gz'
    with gzip.open(out_path, 'wb', compresslevel=9) as f:
        f.write(raw_bytes)
    gz_sz = os.path.getsize(out_path)
    print(f'  Wrote {out_path}: {gz_sz/1024:.1f} KB (raw {len(raw_bytes)/1024:.1f} KB, {n:,} cells)')
    return did_cells, did_cities


# ==============================================================================
# HELPER: TOPOLOGICAL GRAPH CONTRACTION FOR REAL ALIGNMENTS
# ==============================================================================
def contract_line_network(segments, snap_km=0.20, min_node_spacing_km=6.0, urban_spacing_km=3.0,
                          did_cells=None, forced_points=None, dp_tol_km=0.25, merge_km=1.6):
    """
    Given a list of segments: (coords_ll_list, meta_dict),
    snaps touching endpoints into a topological graph, preserves junctions (deg != 2)
    and forced_points (stations/ICs) + periodic urban/rural access nodes,
    and contracts intermediate vertices into smooth DP-simplified polylines.
    Returns (nodes, edges):
      nodes: [{'id': i, 'll': [lon, lat], 'name': str, 'meta': ...}]
      edges: [{'from': u, 'to': v, 'path': [[lon, lat], ...], 'meta': ...}]
    """
    # Spatial hash for endpoint snapping
    inv_snap = 1.0 / max(0.05, snap_km)
    v_coords = []  # [lon, lat]
    v_xy = []      # (x, y)
    v_buckets = collections.defaultdict(list)
    v_forced = {}  # vid -> name/meta

    def get_v(lon, lat):
        x, y = to_xy(lon, lat)
        bx, by = math.floor(x * inv_snap), math.floor(y * inv_snap)
        best = -1
        best_d2 = snap_km * snap_km
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for vid in v_buckets.get((bx + dx, by + dy), ()):
                    vx, vy = v_xy[vid]
                    d2 = (vx - x) ** 2 + (vy - y) ** 2
                    if d2 < best_d2:
                        best_d2 = d2
                        best = vid
        if best >= 0:
            return best
        vid = len(v_coords)
        v_coords.append([lon, lat])
        v_xy.append((x, y))
        v_buckets[(bx, by)].append(vid)
        return vid

    raw_edges = []  # (u, v, pts_ll, meta)
    adj = collections.defaultdict(list)  # vid -> [(eid, other_vid)]

    for coords, meta in segments:
        if len(coords) < 2:
            continue
        # Clip outside Japan
        if not in_japan(coords[0][0], coords[0][1]) and not in_japan(coords[-1][0], coords[-1][1]):
            continue
        u = get_v(coords[0][0], coords[0][1])
        v = get_v(coords[-1][0], coords[-1][1])
        if u == v and len(coords) < 4:
            continue
        eid = len(raw_edges)
        raw_edges.append((u, v, coords, meta))
        adj[u].append((eid, v))
        adj[v].append((eid, u))

    # Map forced_points (e.g. ICs) onto nearest existing vertex within 1.2 km
    if forced_points:
        fp_inv = 1.0 / 1.5
        fbuckets = collections.defaultdict(list)
        for vid, (vx, vy) in enumerate(v_xy):
            fbuckets[(math.floor(vx * fp_inv), math.floor(vy * fp_inv))].append(vid)
        for lon, lat, name in forced_points:
            x, y = to_xy(lon, lat)
            bx, by = math.floor(x * fp_inv), math.floor(y * fp_inv)
            best = -1
            best_d2 = 1.2 * 1.2
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for vid in fbuckets.get((bx + dx, by + dy), ()):
                        vx, vy = v_xy[vid]
                        d2 = (vx - x) ** 2 + (vy - y) ** 2
                        if d2 < best_d2:
                            best_d2 = d2
                            best = vid
            if best >= 0 and best not in v_forced:
                v_forced[best] = name

    # Identify anchor vertices (degree != 2 or forced)
    is_anchor = set()
    for vid in range(len(v_coords)):
        if len(adj[vid]) != 2 or vid in v_forced:
            is_anchor.add(vid)

    # Walk maximal chains between anchors
    visited_e = [False] * len(raw_edges)
    chains = []  # (start_vid, end_vid, full_pts_ll, meta)

    def edge_pts_dir(eid, from_v):
        u, v, pts, meta = raw_edges[eid]
        if u == from_v:
            return pts, v, meta
        return list(reversed(pts)), u, meta

    for start_v in list(is_anchor):
        for eid, nxt in adj[start_v]:
            if visited_e[eid]:
                continue
            visited_e[eid] = True
            pts, cur_v, meta = edge_pts_dir(eid, start_v)
            chain_pts = list(pts)
            while cur_v not in is_anchor:
                # Find unvisited neighbor edge
                found = False
                for ne, nv in adj[cur_v]:
                    if not visited_e[ne]:
                        visited_e[ne] = True
                        npts, cur_v, _ = edge_pts_dir(ne, cur_v)
                        chain_pts.extend(npts[1:])
                        found = True
                        break
                if not found:
                    break
            chains.append((start_v, cur_v, chain_pts, meta))

    # Handle pure closed cycles (no anchors)
    for eid in range(len(raw_edges)):
        if visited_e[eid]:
            continue
        u = raw_edges[eid][0]
        is_anchor.add(u)
        visited_e[eid] = True
        pts, cur_v, meta = edge_pts_dir(eid, u)
        chain_pts = list(pts)
        while cur_v != u:
            found = False
            for ne, nv in adj[cur_v]:
                if not visited_e[ne]:
                    visited_e[ne] = True
                    npts, cur_v, _ = edge_pts_dir(ne, cur_v)
                    chain_pts.extend(npts[1:])
                    found = True
                    break
            if not found:
                break
        chains.append((u, cur_v, chain_pts, meta))

    # Build output nodes & subdivide long chains so cities/rural corridors have access nodes
    out_nodes = []
    out_xy = []
    out_buckets = collections.defaultdict(list)
    MERGE_KM = merge_km
    inv_m = 1.0 / max(0.1, MERGE_KM)

    def add_out_node(lon, lat, name='', force_new=False):
        x, y = to_xy(lon, lat)
        bx, by = math.floor(x * inv_m), math.floor(y * inv_m)
        if not force_new:
            best = -1
            best_d2 = MERGE_KM * MERGE_KM
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for nid in out_buckets.get((bx + dx, by + dy), ()):
                        nx, ny = out_xy[nid]
                        d2 = (nx - x) ** 2 + (ny - y) ** 2
                        if d2 < best_d2:
                            best_d2 = d2
                            best = nid
            if best >= 0:
                if name and not out_nodes[best]['name']:
                    out_nodes[best]['name'] = name
                return best
        nid = len(out_nodes)
        out_nodes.append({'id': nid, 'll': round_ll([lon, lat]), 'name': name})
        out_xy.append((x, y))
        out_buckets[(bx, by)].append(nid)
        return nid

    out_edges = []
    seen_pairs = set()

    for sv, ev, pts, meta in chains:
        if len(pts) < 2:
            continue
        tot_len = path_len_km(pts)
        if tot_len < 0.4:
            continue
        # Subdivide chain based on urban vs rural spacing
        # Compute cumulative km along pts
        cum = [0.0]
        px, py = to_xy(pts[0][0], pts[0][1])
        for lon, lat in pts[1:]:
            nx, ny = to_xy(lon, lat)
            cum.append(cum[-1] + math.hypot(nx - px, ny - py))
            px, py = nx, ny

        split_indices = [0]
        last_km = 0.0
        for i in range(1, len(pts) - 1):
            d_from_last = cum[i] - last_km
            rem = cum[-1] - cum[i]
            lon, lat = pts[i]
            in_urban = False
            if did_cells is not None:
                gx, gy = ll_to_grid(lon, lat)
                in_urban = (gx, gy) in did_cells
            spacing = urban_spacing_km if in_urban else min_node_spacing_km
            if d_from_last >= spacing and rem >= spacing * 0.55:
                split_indices.append(i)
                last_km = cum[i]
        split_indices.append(len(pts) - 1)

        s_name = v_forced.get(sv, '')
        e_name = v_forced.get(ev, '')
        prev_nid = add_out_node(pts[0][0], pts[0][1], s_name)
        for k in range(1, len(split_indices)):
            i0 = split_indices[k - 1]
            i1 = split_indices[k]
            sub = pts[i0:i1 + 1]
            is_last = (k == len(split_indices) - 1)
            nm = e_name if is_last else ''
            nxt_nid = add_out_node(sub[-1][0], sub[-1][1], nm)
            if nxt_nid == prev_nid:
                continue
            simp = dp_simplify_ll(sub, dp_tol_km)
            simp[0] = out_nodes[prev_nid]['ll']
            simp[-1] = out_nodes[nxt_nid]['ll']
            pair = (min(prev_nid, nxt_nid), max(prev_nid, nxt_nid))
            # Avoid exact duplicate parallel edges of same length
            if pair in seen_pairs and len(simp) <= 3:
                prev_nid = nxt_nid
                continue
            seen_pairs.add(pair)
            out_edges.append({
                'from': prev_nid,
                'to': nxt_nid,
                'path': [round_ll(p) for p in simp],
                'meta': meta,
            })
            prev_nid = nxt_nid

    return out_nodes, out_edges


# ==============================================================================
# PART 2: REAL EXPRESSWAYS (N06-25) + 1-DIGIT & 2-DIGIT NATIONAL ROUTES (N10-24)
# ==============================================================================
def build_roads(did_cells):
    t0 = time.time()
    print('[3/4] Extracting N06-25 Expressways & N10-24 National Routes R1..R58...')

    # 1. N06-25 Expressways + ICs
    with zipfile.ZipFile(f'{SCRATCH}/N06-25.zip') as zf:
        hws = json.loads(zf.read('N06-25_GML/UTF-8/N06-25_HighwaySection.geojson'))['features']
        jts = json.loads(zf.read('N06-25_GML/UTF-8/N06-25_Joint.geojson'))['features']

    hw_segs = []
    for f in hws:
        p = f['properties']
        if str(p.get('N06_003')) != '9999':
            continue
        lanes = int(p.get('N06_010') or 4)
        tracks = 4 if lanes >= 4 else 2
        name = str(p.get('N06_007') or '高速道路')
        geom = f['geometry']
        lines = geom['coordinates'] if geom['type'] == 'MultiLineString' else [geom['coordinates']]
        for coords in lines:
            if len(coords) >= 2:
                hw_segs.append(([(c[0], c[1]) for c in coords], {'name': name, 'tracks': tracks}))

    ic_pts = []
    for f in jts:
        p = f['properties']
        if str(p.get('N06_014')) != '9999':
            continue
        name = str(p.get('N06_018') or '')
        if not name:
            continue
        if not name.endswith(('IC', 'JCT', 'SIC', '出入口', 'ランプ')):
            name = name + 'IC'
        c = f['geometry']['coordinates']
        ic_pts.append((c[0], c[1], name))

    hw_nodes, hw_edges = contract_line_network(
        hw_segs,
        snap_km=0.25,
        min_node_spacing_km=28.0,
        urban_spacing_km=9.0,
        did_cells=did_cells,
        forced_points=None,
        dp_tol_km=0.28,
        merge_km=6.5,
    )
    # Name expressway nodes from nearest real N06-25 IC/JCT
    ic_xy = [(to_xy(lon, lat), nm) for lon, lat, nm in ic_pts]
    for n in hw_nodes:
        nx, ny = to_xy(n['ll'][0], n['ll'][1])
        best_nm, best_d2 = '', 6.0 * 6.0
        for (ix, iy), nm in ic_xy:
            d2 = (ix - nx) ** 2 + (iy - ny) ** 2
            if d2 < best_d2:
                best_d2, best_nm = d2, nm
        if best_nm:
            n['name'] = best_nm
    print(f'  N06-25 Expressways: {len(hw_nodes)} ICs/JCTs, {len(hw_edges)} curved edges')

    # 2. N10-24 ALL 58 1-Digit & 2-Digit National Routes (国道1号〜国道58号)
    TRANS = str.maketrans('０１２３４５６７８９', '0123456789')
    nr_segs = []
    nr_nums = set()
    with zipfile.ZipFile(f'{SCRATCH}/N10-24.zip') as zf:
        for zname in sorted(zf.namelist()):
            if not zname.endswith('.geojson'):
                continue
            d = json.loads(zf.read(zname))
            for f in d['features']:
                p = f['properties']
                nm = str(p.get('N01_004') or p.get('N10_004') or '')
                nm_n = nm.translate(TRANS)
                m = re.search(r'国道\s*(\d+)\s*号', nm_n)
                if not m:
                    continue
                num = int(m.group(1))
                if not (1 <= num <= 58):
                    continue
                nr_nums.add(num)
                geom = f['geometry']
                lines = geom['coordinates'] if geom['type'] == 'MultiLineString' else [geom['coordinates']]
                tracks = 4 if num <= 25 else 2
                for coords in lines:
                    if len(coords) >= 2:
                        nr_segs.append(([(c[0], c[1]) for c in coords], {'name': f'国道{num}号', 'num': num, 'tracks': tracks}))

    nr_nodes, nr_edges = contract_line_network(
        nr_segs,
        snap_km=0.25,
        min_node_spacing_km=24.0,
        urban_spacing_km=6.5,
        did_cells=did_cells,
        forced_points=None,
        dp_tol_km=0.25,
        merge_km=5.5,
    )
    print(f'  N10-24 National Routes R1..R58 ({len(nr_nums)}/58): {len(nr_nodes)} junctions, {len(nr_edges)} curved edges ({time.time()-t0:.1f}s)')
    return hw_nodes, hw_edges, nr_nodes, nr_edges


# ==============================================================================
# PART 3: REAL RAILWAYS & STATIONS (N02-25)
# ==============================================================================
# Selected major rail operators & lines nationwide (Shinkansen + all JR trunk/commuter + all subways + all monorails + major private rail)
MAJOR_PRIVATE_OPS = (
    '東京地下鉄', '東京都', '東急電鉄', '小田急電鉄', '京王電鉄', '西武鉄道', '東武鉄道',
    '京成電鉄', '京浜急行電鉄', '相模鉄道', '首都圏新都市鉄道', '東京臨海高速鉄道', '東京モノレール',
    '多摩都市モノレール', '千葉都市モノレール', '横浜市', '横浜高速鉄道', 'ゆりかもめ',
    '大阪市高速電気軌道', '阪急電鉄', '阪神電気鉄道', '近畿日本鉄道', '南海電気鉄道', '京阪電気鉄道',
    '大阪モノレール', '京都市', '神戸市', '北大阪急行電鉄',
    '名古屋鉄道', '名古屋市', '札幌市', '仙台市', '福岡市', '西日本鉄道',
    '広島高速交通', '沖縄都市モノレール', '北九州高速鉄道',
    '青い森鉄道', 'アイジーアールいわて銀河鉄道', 'えちごトキめき鉄道', 'あいの風とやま鉄道',
    'ＩＲいしかわ鉄道', 'ハピラインふくい', '肥薩おれんじ鉄道', 'しなの鉄道',
)

# Distinctive colors for major corridors
LINE_COLORS = {
    '東海道新幹線': '#0066cc', '山陽新幹線': '#0055aa', '九州新幹線': '#d81b60', '西九州新幹線': '#e53935',
    '東北新幹線': '#009944', '北海道新幹線': '#16a34a', '上越新幹線': '#f97316', '北陸新幹線': '#7c3aed',
    '山手線': '#80c241', '中央線': '#f15a22', '総武線': '#ffd400', '東海道線': '#f68b1e',
    '東北線': '#f68b1e', '常磐線': '#00b261', '大阪環状線': '#e60012', '函館線': '#008b45',
    '鹿児島線': '#e60012', '山陽線': '#0072bc', '北陸線': '#2563eb',
}

PALETTE = ['#2563eb', '#dc2626', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#059669', '#4f46e5', '#ea580c']


def color_for_line(name, op):
    for k, col in LINE_COLORS.items():
        if k in name:
            return col
    h = sum(ord(c) * (i + 1) for i, c in enumerate(name + op))
    return PALETTE[h % len(PALETTE)]


def classify_rail(cls, op, name):
    if '新幹線' in name:
        return 'shinkansen', 'elevated', 2, 'shinkansen', 10, 12, 8
    if cls == '23' or 'モノレール' in name or 'モノレール' in op:
        return 'monorail', 'elevated', 2, 'monorail', 6, 10, 6
    if any(k in op for k in ('東京地下鉄', '大阪市高速電気軌道', '札幌市', '仙台市', '名古屋市', '京都市', '神戸市', '横浜市', '福岡市')) or (op == '東京都' and '荒川' not in name and '舎人' not in name):
        return 'subway', 'underground', 2, 'commuter', 8, 12, 8
    if cls == '21' or '路面' in name or '軌道' in name:
        return 'tram', 'surface', 2, 'tram', 2, 8, 6
    # Major commuter trunks
    if any(k in name for k in ('山手', '中央', '総武', '東海道', '京浜', '横須賀', '常磐', '高崎', '宇都宮', '埼京', '武蔵野', '京葉', '大阪環状', '京都', '神戸', '東横', '田園都市', '小田原', '京王', '池袋', '新宿', '伊勢崎', '東上', '本線', '奈良', '大阪線', '名古屋線', '千歳', '鹿児島')):
        return 'commuter_rail', 'surface', 2, 'commuter', 8, 10, 6
    if cls == '11':
        return 'rail', 'surface', 2, 'suburban', 4, 4, 2
    return 'rail', 'surface', 2, 'commuter', 6, 6, 4


def build_railways(did_cells):
    t0 = time.time()
    print('[4/4] Extracting N02-25 Railways & Stations (real alignments)...')
    with zipfile.ZipFile(f'{SCRATCH}/N02-25.zip') as zf:
        secs = json.loads(zf.read('N02-25_GML/UTF-8/N02-25_RailroadSection.geojson'))['features']
        stns = json.loads(zf.read('N02-25_GML/UTF-8/N02-25_Station.geojson'))['features']

    # Group sections and stations by (op, lineName)
    line_secs = collections.defaultdict(list)
    line_cls = {}
    for f in secs:
        p = f['properties']
        cls = str(p.get('N02_001') or '')
        op = str(p.get('N02_004') or '')
        name = str(p.get('N02_003') or '')
        # Filter to Shinkansen + ALL JR + Major Private/Subway/Monorail
        is_shink = '新幹線' in name
        is_jr = (cls == '11')
        is_major_priv = any(m in op for m in MAJOR_PRIVATE_OPS)
        if not (is_shink or is_jr or is_major_priv):
            continue
        if cls in ('13', '14', '15', '16', '24', '25') and not is_major_priv:
            continue
        geom = f['geometry']
        lines = geom['coordinates'] if geom['type'] == 'MultiLineString' else [geom['coordinates']]
        for coords in lines:
            if len(coords) >= 2:
                line_secs[(op, name)].append([(c[0], c[1]) for c in coords])
                line_cls[(op, name)] = cls

    # Station points by (op, lineName) -> [(lon, lat, stnName)]
    line_stns = collections.defaultdict(list)
    for f in stns:
        p = f['properties']
        op = str(p.get('N02_004') or '')
        name = str(p.get('N02_003') or '')
        if (op, name) not in line_secs:
            continue
        sname = str(p.get('N02_005') or '')
        geom = f['geometry']
        coords = geom['coordinates']
        if geom['type'] == 'LineString' and coords:
            mid = coords[len(coords) // 2]
            lon, lat = mid[0], mid[1]
        elif geom['type'] == 'Point':
            lon, lat = coords[0], coords[1]
        else:
            continue
        if in_japan(lon, lat):
            line_stns[(op, name)].append((lon, lat, sname))

    # Build unified rail station node pool (separate namespaces for shinkansen vs conventional rail)
    shink_nodes = []
    shink_xy = []
    rail_nodes = []
    rail_xy = []

    def get_or_add_stn(lon, lat, name, is_shink):
        pool = shink_nodes if is_shink else rail_nodes
        pxy = shink_xy if is_shink else rail_xy
        x, y = to_xy(lon, lat)
        merge_r = 2.5 if is_shink else 3.8
        r2 = merge_r * merge_r
        best = -1
        best_d2 = r2
        for i, (vx, vy) in enumerate(pxy):
            d2 = (vx - x) ** 2 + (vy - y) ** 2
            if d2 < best_d2:
                best_d2 = d2
                best = i
        if best >= 0:
            if name and not pool[best]['name']:
                pool[best]['name'] = name
            return best
        nid = len(pool)
        lbl = name if (not name or name.endswith('駅')) else f'{name}駅'
        pool.append({'id': nid, 'll': round_ll([lon, lat]), 'name': lbl, 'kind': 'shinkansen_station' if is_shink else 'station'})
        pxy.append((x, y))
        return nid

    # For each line, stitch segments into ordered chains and snap stations along chains
    rail_edges = []
    transit_lines = []
    edge_dedup = set()

    # Sort so Shinkansen & major trunks come first (clean naming of shared hub stations!)
    def line_priority(key):
        op, name = key
        if '新幹線' in name:
            return (0, -len(line_secs[key]))
        if '旅客鉄道' in op:
            return (1, -len(line_secs[key]))
        return (2, -len(line_secs[key]))

    for key in sorted(line_secs.keys(), key=line_priority):
        op, name = key
        cls = line_cls[key]
        kind, grade, tracks, stock, consist, tph, tph_off = classify_rail(cls, op, name)
        is_shink = (kind == 'shinkansen')

        segs = line_secs[key]
        st_list = line_stns.get(key, [])
        # Skip tiny industrial spurs / < 2 stations
        if len(st_list) < 2:
            continue

        # Contract segments of this single line cleanly
        min_sp = 28.0 if is_shink else (24.0 if cls == '11' else 9.0)
        urb_sp = 20.0 if is_shink else 6.0
        # Build chain via contract_line_network with forced station points for Shinkansen
        l_nodes, l_edges = contract_line_network(
            [(s, {}) for s in segs],
            snap_km=0.22,
            min_node_spacing_km=min_sp,
            urban_spacing_km=urb_sp,
            did_cells=did_cells,
            forced_points=st_list if is_shink else None,
            dp_tol_km=0.24,
            merge_km=3.0 if is_shink else 4.2,
        )
        if not l_edges:
            continue

        # Name every l_node from nearest real N02 station on this line
        st_xy = [(to_xy(lon, lat), sn) for lon, lat, sn in st_list]
        l_to_global = {}
        for ln in l_nodes:
            lx, ly = to_xy(ln['ll'][0], ln['ll'][1])
            best_nm = ln['name']
            best_d2 = 3.5 * 3.5
            for (sx, sy), sn in st_xy:
                d2 = (sx - lx) ** 2 + (sy - ly) ** 2
                if d2 < best_d2:
                    best_d2 = d2
                    best_nm = sn
            gid = get_or_add_stn(ln['ll'][0], ln['ll'][1], best_nm or name, is_shink)
            l_to_global[ln['id']] = gid

        # Emit curved rail edges & collect adjacency to build a clean main transit route
        line_adj = collections.defaultdict(list)
        line_edge_count = 0
        for le in l_edges:
            u = l_to_global[le['from']]
            v = l_to_global[le['to']]
            if u == v:
                continue
            pool = shink_nodes if is_shink else rail_nodes
            ekey = (is_shink, min(u, v), max(u, v))
            if ekey not in edge_dedup:
                edge_dedup.add(ekey)
                path = list(le['path'])
                path[0] = pool[u]['ll']
                path[-1] = pool[v]['ll']
                rail_edges.append({
                    'shink': 1 if is_shink else 0,
                    'from': u,
                    'to': v,
                    'kind': kind,
                    'grade': grade,
                    'tracks': tracks,
                    'path': path,
                })
                line_edge_count += 1
            if v not in line_adj[u]:
                line_adj[u].append(v)
            if u not in line_adj[v]:
                line_adj[v].append(u)

        if not line_adj:
            continue

        # Extract longest simple path (for transit service routing)
        # Start from a degree-1 terminal if any, else any node
        terms = [u for u, nbs in line_adj.items() if len(nbs) == 1]
        starts = terms if terms else list(line_adj.keys())[:4]
        best_route = []
        for s in starts[:8]:
            # Greedy / BFS longest chain in this line's subgraph
            parent = {s: None}
            dist = {s: 0}
            q = collections.deque([s])
            far = s
            while q:
                cur = q.popleft()
                if dist[cur] > dist[far]:
                    far = cur
                for nb in line_adj[cur]:
                    if nb not in parent:
                        parent[nb] = cur
                        dist[nb] = dist[cur] + 1
                        q.append(nb)
            route = []
            cur = far
            while cur is not None:
                route.append(cur)
                cur = parent[cur]
            route.reverse()
            if len(route) > len(best_route):
                best_route = route

        # Close loop lines (like 山手線 / 大阪環状線) if endpoints are adjacent
        if len(best_route) >= 4 and best_route[0] in line_adj[best_route[-1]]:
            best_route.append(best_route[0])

        if len(best_route) >= 2:
            # Keep transit service on Shinkansen + major commuter/subway/monorail + trunk lines (>=3 stops or shinkansen)
            if is_shink or len(best_route) >= 3 or kind in ('subway', 'monorail'):
                transit_lines.append({
                    'name': name,
                    'op': op,
                    'shink': 1 if is_shink else 0,
                    'color': color_for_line(name, op),
                    'stops': best_route,
                    'tph': tph,
                    'tphOff': tph_off,
                    'consist': consist,
                    'stock': stock,
                })

    print(
        f'  N02-25 Railways done in {time.time()-t0:.1f}s: '
        f'shink_stns={len(shink_nodes)}, rail_stns={len(rail_nodes)}, '
        f'rail_edges={len(rail_edges)}, transit_lines={len(transit_lines)}'
    )
    return shink_nodes, rail_nodes, rail_edges, transit_lines


def main():
    t_all = time.time()
    did_cells, did_cities = build_landuse()
    hw_nodes, hw_edges, nr_nodes, nr_edges = build_roads(did_cells)
    shink_nodes, rail_nodes, rail_edges, transit_lines = build_railways(did_cells)

    # Compact JSON representation (arrays instead of verbose dict keys for edges/nodes)
    payload = {
        'v': 1,
        'didCities': [[c['name'], c['lon'], c['lat'], c['pop'], c['rKm']] for c in did_cities],
        'hwNodes': [[n['ll'][0], n['ll'][1], n['name']] for n in hw_nodes],
        'hwEdges': [[e['from'], e['to'], e['meta'].get('tracks', 4), e['path']] for e in hw_edges],
        'nrNodes': [[n['ll'][0], n['ll'][1], n['name']] for n in nr_nodes],
        'nrEdges': [[e['from'], e['to'], e['meta'].get('tracks', 2), e['meta'].get('num', 0), e['path']] for e in nr_edges],
        'shinkNodes': [[n['ll'][0], n['ll'][1], n['name']] for n in shink_nodes],
        'railNodes': [[n['ll'][0], n['ll'][1], n['name']] for n in rail_nodes],
        'railEdges': [[e['shink'], e['from'], e['to'], e['kind'], e['grade'], e['tracks'], e['path']] for e in rail_edges],
        'transit': [[t['name'], t['shink'], t['color'], t['stops'], t['tph'], t['tphOff'], t['consist'], t['stock']] for t in transit_lines],
    }
    raw = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    out_path = f'{OUT_DIR}/modern-japan-infra.json.gz'
    with gzip.open(out_path, 'wb', compresslevel=9) as f:
        f.write(raw)
    gz_sz = os.path.getsize(out_path)
    print(f'Wrote {out_path}: {gz_sz/1024:.1f} KB (raw {len(raw)/1024:.1f} KB)')
    print(f'ALL DONE in {time.time()-t_all:.1f}s!')


if __name__ == '__main__':
    main()
