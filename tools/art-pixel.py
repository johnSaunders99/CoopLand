# 碼嶼 M6 像素後製：把圖像模型畫的「純色底」原圖去背、切格、縮成真正的像素圖，輸出圖集和 JSON。
# 只在製作素材時用，App 和測試都不需要它。需要 Pillow 和 numpy（scipy 可有可無）。
#
#   python -B tools/art-pixel.py prep   <in.png> <out.png> [--bg e8e8e8] [--size 768]
#   python -B tools/art-pixel.py sheet  <src.png> --out <dir> --name opus [--grid 4x4] [--cell 48] [--step 0] [--colors 24]
#   python -B tools/art-pixel.py island <src.png> --out <dir> --name canyon [--size native|128w|WxH] [--colors 32]
#   python -B tools/art-pixel.py pieces <src.png> --out <dir> --name clouds [--width 96] [--rows 2] [--no-outline]
#
# 做法：從圖邊灌水找出背景（只去掉和邊緣相連、顏色接近背景的區域）→ 在原尺寸把前景量化成固定色盤
# → 每個目標像素在對應的原圖區塊中央取樣、多數決定色（邊緣不會糊）→ 補輪廓、清孤立點。
# 同一張合集圖用同一個縮放比（取第 1 格量身高），每格以腳底中心對齊錨點，播放時不會跳。
import argparse
import json
import os

import numpy as np
from PIL import Image

ANIMS = ['idle', 'think', 'type', 'test', 'wave', 'confused', 'sleep', 'cheer']


def rgb(path):
    return np.asarray(Image.open(path).convert('RGB')).astype(np.int32)


def corner_color(a):
    k = max(4, min(a.shape[:2]) // 64)
    parts = [a[:k, :k], a[:k, -k:], a[-k:, :k], a[-k:, -k:]]
    return np.median(np.concatenate([p.reshape(-1, 3) for p in parts]), axis=0)


def connected_to_border(mask):
    try:
        from scipy import ndimage
        lab, _ = ndimage.label(mask)
        edge = np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))
        return np.isin(lab, edge[edge > 0])
    except ImportError:
        out = np.zeros_like(mask)
        out[0], out[-1], out[:, 0], out[:, -1] = mask[0], mask[-1], mask[:, 0], mask[:, -1]
        while True:
            grown = out.copy()
            grown[1:] |= out[:-1]
            grown[:-1] |= out[1:]
            grown[:, 1:] |= out[:, :-1]
            grown[:, :-1] |= out[:, 1:]
            grown &= mask
            if (grown == out).all():
                return out
            out = grown


def smooth_background(a, t):
    """Background that is not flat (gradients, glow): smooth pixels connected to the border; the dark outline stops the fill."""
    d = np.zeros(a.shape[:2], np.int32)
    dx = np.abs(a[:, 1:] - a[:, :-1]).sum(2)
    dy = np.abs(a[1:] - a[:-1]).sum(2)
    d[:, 1:] = np.maximum(d[:, 1:], dx)
    d[:, :-1] = np.maximum(d[:, :-1], dx)
    d[1:] = np.maximum(d[1:], dy)
    d[:-1] = np.maximum(d[:-1], dy)
    back = connected_to_border(d < t)
    # Anti-aliased rim between background and outline: absorb non-smooth pixels whose colour is close to an adjacent background pixel.
    for _ in range(3):
        near = np.zeros_like(back)
        near[1:] |= back[:-1]
        near[:-1] |= back[1:]
        near[:, 1:] |= back[:, :-1]
        near[:, :-1] |= back[:, 1:]
        cand = near & ~back
        if not cand.any():
            break
        mean = np.zeros(a.shape, np.float64)
        cnt = np.zeros(a.shape[:2], np.float64)
        for sl_src, sl_dst in (((slice(None, -1),), (slice(1, None),)), ((slice(1, None),), (slice(None, -1),)),
                               ((slice(None), slice(None, -1)), (slice(None), slice(1, None))),
                               ((slice(None), slice(1, None)), (slice(None), slice(None, -1)))):
            m = back[sl_src]
            mean[sl_dst] += a[sl_src] * m[..., None]
            cnt[sl_dst] += m
        ref = mean / np.maximum(cnt, 1)[..., None]
        back |= cand & (np.abs(a - ref).sum(2) < 3 * t)
    return back, corner_color(a)


def clear_holes(a, back, t, max_diff, radius=16):
    """Gaps enclosed by the drawing (between bridge rails and planks) keep the glow background. A smooth enclosed region whose
    colour matches the background just outside the drawing nearby is background too."""
    from scipy import ndimage
    d = np.zeros(a.shape[:2], np.int32)
    dx = np.abs(a[:, 1:] - a[:, :-1]).sum(2)
    dy = np.abs(a[1:] - a[:-1]).sum(2)
    d[:, 1:] = np.maximum(d[:, 1:], dx); d[:, :-1] = np.maximum(d[:, :-1], dx)
    d[1:] = np.maximum(d[1:], dy); d[:-1] = np.maximum(d[:-1], dy)
    ring = back & ndimage.binary_dilation(~back, iterations=radius)
    lab, n = ndimage.label((d < t) & ~back)
    back = back.copy()
    for k, sl in enumerate(ndimage.find_objects(lab), 1):
        m = lab[sl] == k
        if m.sum() < 30:
            continue
        y0, y1 = max(0, sl[0].start - 2 * radius), sl[0].stop + 2 * radius
        x0, x1 = max(0, sl[1].start - 2 * radius), sl[1].stop + 2 * radius
        near = ring[y0:y1, x0:x1]
        if not near.any():
            continue
        if np.abs(a[sl][m].mean(0) - np.median(a[y0:y1, x0:x1][near], axis=0)).sum() < max_diff:
            back[sl] |= m
    return back


def background_mask(a, tol, fringe, smooth=0):
    if smooth:
        return smooth_background(a, smooth)
    bg = corner_color(a)
    dist = np.abs(a - bg).sum(axis=2)
    back = connected_to_border(dist < tol)
    # Key colour showing through enclosed gaps (inside an arch, between bridge ropes): nearly exact key = background too.
    back |= dist < tol // 2
    # 色溢：緊貼背景、又帶著背景色調的邊緣像素也算背景（膨脹兩次，只吃「偏背景色」的像素）。
    for _ in range(2):
        near = np.zeros_like(back)
        near[1:] |= back[:-1]
        near[:-1] |= back[1:]
        near[:, 1:] |= back[:, :-1]
        near[:, :-1] |= back[:, 1:]
        back |= near & (dist < fringe)
    return back, bg


def kmeans(px, k, seed=7, rounds=20):
    rng = np.random.default_rng(seed)
    if len(px) > 80000:
        px = px[rng.choice(len(px), 80000, replace=False)]
    px = px.astype(np.float64)
    centers = [px[rng.integers(len(px))]]
    for _ in range(1, k):
        d = np.min(((px[:, None, :] - np.array(centers)[None]) ** 2).sum(-1), axis=1)
        centers.append(px[rng.choice(len(px), p=d / d.sum())])
    c = np.array(centers)
    for _ in range(rounds):
        lab = ((px[:, None, :] - c[None]) ** 2).sum(-1).argmin(1)
        for i in range(k):
            if (lab == i).any():
                c[i] = px[lab == i].mean(0)
    return np.round(c).astype(np.int32)


def nearest(a, palette):
    flat = a.reshape(-1, 3)
    out = np.empty(len(flat), np.int32)
    for i in range(0, len(flat), 200000):
        chunk = flat[i:i + 200000]
        out[i:i + 200000] = ((chunk[:, None, :] - palette[None]) ** 2).sum(-1).argmin(1)
    return out.reshape(a.shape[:2])


def sample(labels, x0, y0, step, w, h, inner=0.7, n=5):
    """Target pixel (tx,ty) covers source [x0+tx*step, +step) x [y0+ty*step, +step); vote on n*n central samples."""
    offs = (0.5 + (np.arange(n) - (n - 1) / 2) * inner / n) * step
    tx, ty = np.meshgrid(np.arange(w), np.arange(h))
    sx = (x0 + tx[..., None, None] * step + offs[None, None, None, :]).astype(int)
    sy = (y0 + ty[..., None, None] * step + offs[None, None, :, None]).astype(int)
    H, W = labels.shape
    inside = (sx >= 0) & (sx < W) & (sy >= 0) & (sy < H)
    votes = np.where(inside, labels[np.clip(sy, 0, H - 1), np.clip(sx, 0, W - 1)], -1).reshape(h, w, -1)
    out = np.full((h, w), -1, np.int32)
    for y in range(h):
        for x in range(w):
            v = votes[y, x]
            if (v < 0).sum() * 2 >= len(v):
                continue
            out[y, x] = np.bincount(v[v >= 0]).argmax()
    return out


def autocorr(p):
    p = p.astype(np.float64) - p.mean()
    r = np.correlate(p, p, 'full')[len(p) - 1:]
    return r / r[0] if r[0] else r


def native_period(a, fg, boxes, lo=4.0, hi=16.0):
    """The model's own pixel size, from the autocorrelation of colour edges inside each cell (averaged over x and y)."""
    curves = []
    for x0, y0, x1, y1 in boxes:
        crop, m = a[y0:y1, x0:x1], fg[y0:y1, x0:x1]
        ex = ((np.abs(np.diff(crop, axis=1)).sum(2) > 40) & m[:, 1:]).sum(0)
        ey = ((np.abs(np.diff(crop, axis=0)).sum(2) > 40) & m[1:]).sum(1)
        for prof in (ex, ey):
            if prof.sum() > 0:
                curves.append(autocorr(prof)[:int(hi * 4) + 2])
    ac = np.mean(curves, axis=0)
    cands = np.arange(lo, hi, 0.05)
    at = lambda x: np.interp(x, np.arange(len(ac)), ac)
    # Peaks at multiples of the period minus troughs half-way between: small lags are high anyway, so score contrast.
    score = [sum(at(k * p) - at((k - 0.5) * p) for k in range(1, 4)) for p in cands]
    return float(cands[int(np.argmax(score))])


def phase(profile, p):
    """Offset of the grid lines inside a cell: edges between column c and c+1 sit at boundary c+1."""
    best, arg = -1, 0.0
    for ph in np.arange(0, p, 0.25):
        pos = np.round(np.arange(ph, len(profile), p)).astype(int) - 1
        pos = pos[(pos >= 0) & (pos < len(profile))]
        s = profile[pos].sum()
        if s > best:
            best, arg = s, ph
    return float(arg)


def tidy(lab, palette):
    h, w = lab.shape
    opaque = lab >= 0
    pad = np.pad(opaque, 1)
    n4 = pad[:-2, 1:-1].astype(int) + pad[2:, 1:-1] + pad[1:-1, :-2] + pad[1:-1, 2:]
    lab = lab.copy()
    lab[opaque & (n4 == 0)] = -1  # 孤立點
    holes = ~opaque & (n4 == 4)
    if holes.any():  # 單點破洞：用鄰居多數色補
        p = np.pad(lab, 1, constant_values=-1)
        for y, x in zip(*np.nonzero(holes)):
            nb = [p[y, x + 1], p[y + 2, x + 1], p[y + 1, x], p[y + 1, x + 2]]
            lab[y, x] = max(set(nb), key=nb.count)
    # 輪廓：剪影邊上的像素換成同色系的深色（若本來就夠深則不變）。
    opaque = lab >= 0
    pad = np.pad(opaque, 1)
    edge = opaque & ~(pad[:-2, 1:-1] & pad[2:, 1:-1] & pad[1:-1, :-2] & pad[1:-1, 2:])
    lum = palette @ np.array([299, 587, 114]) / 1000
    dark = {}
    for i in range(len(palette)):
        want = palette[i] * 0.42
        cand = [j for j in range(len(palette)) if lum[j] <= max(lum[i] * 0.6, 60)]
        dark[i] = min(cand or [int(lum.argmin())], key=lambda j: ((palette[j] - want) ** 2).sum())
    for y, x in zip(*np.nonzero(edge)):
        if lum[lab[y, x]] > 70:
            lab[y, x] = dark[lab[y, x]]
    return lab


def to_rgba(lab, palette):
    out = np.zeros(lab.shape + (4,), np.uint8)
    m = lab >= 0
    out[m, :3] = palette[lab[m]]
    out[m, 3] = 255
    return Image.fromarray(out, 'RGBA')


def bbox(mask):
    ys, xs = np.nonzero(mask)
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1


def preview(img, scale, bg=(214, 232, 246)):
    big = img.resize((img.width * scale, img.height * scale), Image.NEAREST)
    base = Image.new('RGBA', big.size, bg + (255,))
    base.alpha_composite(big)
    return base


def cmd_prep(a):
    im = Image.open(a.src).convert('RGBA')
    bg = Image.new('RGBA', im.size, tuple(int(a.bg[i:i + 2], 16) for i in (0, 2, 4)) + (255,))
    bg.alpha_composite(im)
    bg.convert('RGB').resize((a.size, a.size), Image.LANCZOS).save(a.dst)


def cmd_sheet(a):
    src = rgb(a.src)
    back, bgc = background_mask(src, a.tol, a.fringe, a.smooth)
    gx, gy = map(int, a.grid.split('x'))
    H, W = back.shape
    cw, ch = W / gx, H / gy
    fg = ~back
    palette = kmeans(src[fg], a.colors)
    labels = np.where(fg, nearest(src, palette), -1)
    cells, info = [], []
    boxes = [(int(i % gx * cw), int(i // gx * ch), int((i % gx + 1) * cw), int((i // gx + 1) * ch)) for i in range(gx * gy)]
    # Sample on the model's own pixel grid (size and per-cell phase), not on a size we pick: otherwise the two grids beat.
    step = a.step or native_period(src, fg, boxes, hi=a.max_step)
    for i, (x0, y0, x1, y1) in enumerate(boxes):
        m = fg[y0:y1, x0:x1]
        if m.sum() < 50:
            raise SystemExit(f'cell {i} is empty')
        bx0, by0, bx1, by1 = bbox(m)
        touches = bx0 == 0 or by0 == 0 or bx1 == m.shape[1] or by1 == m.shape[0]
        crop = src[y0:y1, x0:x1]
        phx = phase((np.abs(np.diff(crop, axis=1)).sum(2) > 40).sum(0), step)
        phy = phase((np.abs(np.diff(crop, axis=0)).sum(2) > 40).sum(1), step)
        nat = sample(labels, x0 + phx - step, y0 + phy - step, step, int((x1 - x0) / step) + 2, int((y1 - y0) / step) + 2)
        nm = nat >= 0
        if not nm.any():
            raise SystemExit(f'cell {i} vanished after sampling')
        try:  # drop stray specks (leftover glow, floor marks); keep the body and real props such as the laptop
            from scipy import ndimage
            comp, n = ndimage.label(nm)
            if n > 1:
                sizes = np.bincount(comp.ravel())[1:]
                keep = np.nonzero(sizes >= max(4, 0.03 * sizes.max()))[0] + 1
                nm &= np.isin(comp, keep)
                nat = np.where(nm, nat, -1)
        except ImportError:
            pass
        nx0, ny0, nx1, ny1 = bbox(nm)
        rows = nm[ny0 + int((ny1 - ny0) * 0.65):ny1]
        fx = int(round(np.median(np.nonzero(rows)[1]))) if rows.any() else (nx0 + nx1) // 2
        dx, dy = int(a.anchor_x) - fx, int(a.anchor_y) - ny1
        out = np.full((a.cell, a.cell), -1, np.int32)
        ys, xs = np.nonzero(nm)
        ty, tx = ys + dy, xs + dx
        ok = (ty >= 0) & (ty < a.cell) & (tx >= 0) & (tx < a.cell)
        out[ty[ok], tx[ok]] = nat[ys[ok], xs[ok]]
        cells.append(tidy(out, palette))
        info.append({'cell': i, 'srcBox': [int(x0 + bx0), int(y0 + by0), int(x0 + bx1), int(y0 + by1)], 'touchesEdge': bool(touches),
                     'size': [int(nx1 - nx0), int(ny1 - ny0)], 'clipped': int((~ok).sum())})
    os.makedirs(a.out, exist_ok=True)
    atlas = Image.new('RGBA', (gx * a.cell, gy * a.cell))
    for i, lab in enumerate(cells):
        atlas.paste(to_rgba(lab, palette), ((i % gx) * a.cell, (i // gx) * a.cell))
    atlas.save(os.path.join(a.out, f'{a.name}.png'))
    used = sorted({int(v) for lab in cells for v in np.unique(lab) if v >= 0})
    meta = {'name': a.name, 'cell': [a.cell, a.cell], 'anchor': [a.anchor_x, a.anchor_y], 'grid': [gx, gy],
            'anims': {n: [2 * k, 2 * k + 1] for k, n in enumerate(ANIMS)} if gx * gy == 16 else {},
            'colors': len(used), 'sourcePxPerPixel': round(step, 2), 'figureHeight': int(np.median([c['size'][1] for c in info])), 'background': [int(v) for v in bgc], 'cells': info}
    with open(os.path.join(a.out, f'{a.name}.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    preview(atlas, 4).save(os.path.join(a.out, f'{a.name}-preview.png'))
    frames = []
    for f in range(2):
        strip = Image.new('RGBA', (len(ANIMS) * a.cell, a.cell))
        for k in range(len(ANIMS)):
            strip.paste(to_rgba(cells[2 * k + f], palette), (k * a.cell, 0))
        frames.append(preview(strip, 4).convert('P', palette=Image.ADAPTIVE))
    frames[0].save(os.path.join(a.out, f'{a.name}-anim.gif'), save_all=True, append_images=frames[1:], duration=450, loop=0)
    print(json.dumps({k: meta[k] for k in ('name', 'colors', 'sourcePxPerPixel', 'background')}),
          'edge-touching cells:', [c['cell'] for c in info if c['touchesEdge']])


def cmd_island(a):
    src = rgb(a.src)
    back, bgc = background_mask(src, a.tol, a.fringe, a.smooth)
    fg = ~back
    bx0, by0, bx1, by1 = bbox(fg)
    palette = kmeans(src[fg], a.colors)
    labels = np.where(fg, nearest(src, palette), -1)
    if a.size == 'native' or a.size.endswith('w'):
        # Native: keep the model's own pixel grid. "128w": a fixed width so every island has the same pixel density;
        # the step is then fixed by the width, but the grid phase is still aligned to the drawing's edges.
        step = a.step or (native_period(src, fg, [(bx0, by0, bx1, by1)]) if a.size == 'native' else (bx1 - bx0) / int(a.size[:-1]))
        crop = src[by0:by1, bx0:bx1]
        phx = phase((np.abs(np.diff(crop, axis=1)).sum(2) > 40).sum(0), step)
        phy = phase((np.abs(np.diff(crop, axis=0)).sum(2) > 40).sum(1), step)
        nat = sample(labels, bx0 + phx - step, by0 + phy - step, step, int((bx1 - bx0) / step) + 2, int((by1 - by0) / step) + 2)
        nx0, ny0, nx1, ny1 = bbox(nat >= 0)
        lab = tidy(nat[ny0:ny1, nx0:nx1], palette)
    else:
        tw, th = map(int, a.size.split('x'))
        step = max((bx1 - bx0) / tw, (by1 - by0) / th)
        sx0 = (bx0 + bx1) / 2 - tw / 2 * step
        sy0 = by1 - th * step
        lab = tidy(sample(labels, sx0, sy0, step, tw, th), palette)
    os.makedirs(a.out, exist_ok=True)
    img = to_rgba(lab, palette)
    img.save(os.path.join(a.out, f'{a.name}.png'))
    preview(img, 3).save(os.path.join(a.out, f'{a.name}-preview.png'))
    print(json.dumps({'name': a.name, 'colors': len({int(v) for v in np.unique(lab) if v >= 0}),
                      'sourcePxPerPixel': round(step, 2), 'size': [int(lab.shape[1]), int(lab.shape[0])], 'background': [int(v) for v in bgc]}))


def cmd_pieces(a):
    """Several separate objects on one background (bridge parts, airship frames, clouds): cut each one out, all on one scale."""
    from scipy import ndimage
    src = rgb(a.src)
    back, bgc = background_mask(src, a.tol, a.fringe, a.smooth)
    if a.holes:
        back = clear_holes(src, back, a.smooth or 10, a.holes)
    fg = ~back
    # Parts of one object that do not touch (cloud puffs, thin ropes) are joined by growing the mask a little before labelling.
    grown = ndimage.binary_dilation(fg, iterations=a.join) if a.join else fg
    comp, n = ndimage.label(grown)
    comp = np.where(fg, comp, 0)
    sizes = np.bincount(comp.ravel(), minlength=n + 1)[1:]
    keep = [k + 1 for k in range(n) if sizes[k] >= a.min_area * sizes.max()]
    boxes = {k: bbox(comp == k) for k in keep}
    H = src.shape[0]
    rows = max(1, a.rows)
    keep.sort(key=lambda k: (int((boxes[k][1] + boxes[k][3]) / 2 // (H / rows)), boxes[k][0]))
    palette = kmeans(src[fg], a.colors)
    labels = np.where(fg, nearest(src, palette), -1)
    widest = max(boxes[k][2] - boxes[k][0] for k in keep)
    step = a.step or (widest / a.width if a.width else native_period(src, fg, list(boxes.values())))
    pieces = []
    for k in keep:
        bx0, by0, bx1, by1 = boxes[k]
        own = np.where(comp == k, labels, -1)
        crop = src[by0:by1, bx0:bx1]
        phx = phase((np.abs(np.diff(crop, axis=1)).sum(2) > 40).sum(0), step)
        phy = phase((np.abs(np.diff(crop, axis=0)).sum(2) > 40).sum(1), step)
        nat = sample(own, bx0 + phx - step, by0 + phy - step, step, int((bx1 - bx0) / step) + 2, int((by1 - by0) / step) + 2)
        if not (nat >= 0).any():
            continue
        nx0, ny0, nx1, ny1 = bbox(nat >= 0)
        pieces.append((tidy(nat[ny0:ny1, nx0:nx1], palette) if a.outline else nat[ny0:ny1, nx0:nx1], [int(bx0), int(by0), int(bx1), int(by1)]))
    os.makedirs(a.out, exist_ok=True)
    gap = 2
    W = sum(p.shape[1] for p, _ in pieces) + gap * (len(pieces) - 1)
    Hh = max(p.shape[0] for p, _ in pieces)
    atlas = Image.new('RGBA', (W, Hh))
    rects, x = [], 0
    for i, (lab, src_box) in enumerate(pieces):
        img = to_rgba(lab, palette)
        img.save(os.path.join(a.out, f'{a.name}-{i}.png'))
        atlas.paste(img, (x, 0))
        rects.append({'x': x, 'y': 0, 'w': int(lab.shape[1]), 'h': int(lab.shape[0]), 'srcBox': src_box})
        x += lab.shape[1] + gap
    atlas.save(os.path.join(a.out, f'{a.name}.png'))
    preview(atlas, 3).save(os.path.join(a.out, f'{a.name}-preview.png'))
    meta = {'name': a.name, 'sourcePxPerPixel': round(step, 2), 'colors': len({int(v) for p, _ in pieces for v in np.unique(p) if v >= 0}),
            'background': [int(v) for v in bgc], 'pieces': rects}
    with open(os.path.join(a.out, f'{a.name}.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    print(json.dumps({k: meta[k] for k in ('name', 'sourcePxPerPixel', 'colors')}), [(r['w'], r['h']) for r in rects])


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest='cmd', required=True)
    q = sub.add_parser('prep')
    q.add_argument('src'); q.add_argument('dst')
    q.add_argument('--bg', default='e8e8e8'); q.add_argument('--size', type=int, default=768)
    for name in ('sheet', 'island'):
        q = sub.add_parser(name)
        q.add_argument('src'); q.add_argument('--out', required=True); q.add_argument('--name', required=True)
        q.add_argument('--tol', type=int, default=110); q.add_argument('--fringe', type=int, default=260)
        q.add_argument('--smooth', type=int, default=0, help='non-flat background: neighbour-difference threshold, e.g. 24')
        if name == 'sheet':
            q.add_argument('--grid', default='4x4'); q.add_argument('--cell', type=int, default=48)
            q.add_argument('--step', type=float, default=0, help='source px per pixel; 0 = detect'); q.add_argument('--max-step', type=float, default=9); q.add_argument('--colors', type=int, default=24)
            q.add_argument('--anchor-x', type=float, default=24); q.add_argument('--anchor-y', type=float, default=46)
        else:
            q.add_argument('--size', default='native', help='native, or WxH to force'); q.add_argument('--step', type=float, default=0); q.add_argument('--colors', type=int, default=32)
    q = sub.add_parser('pieces')
    q.add_argument('src'); q.add_argument('--out', required=True); q.add_argument('--name', required=True)
    q.add_argument('--tol', type=int, default=110); q.add_argument('--fringe', type=int, default=260); q.add_argument('--smooth', type=int, default=0)
    q.add_argument('--step', type=float, default=0, help='source px per pixel; 0 = from --width, else detect')
    q.add_argument('--width', type=int, default=0, help='target width of the widest piece')
    q.add_argument('--colors', type=int, default=24); q.add_argument('--rows', type=int, default=1, help='rows of pieces, for reading order')
    q.add_argument('--join', type=int, default=6, help='px gap still counted as one piece'); q.add_argument('--min-area', type=float, default=0.02)
    q.add_argument('--no-outline', dest='outline', action='store_false')
    q.add_argument('--holes', type=int, default=0, help='also clear enclosed smooth gaps within this colour distance of the nearby background, e.g. 60')
    a = p.parse_args()
    {'prep': cmd_prep, 'sheet': cmd_sheet, 'island': cmd_island, 'pieces': cmd_pieces}[a.cmd](a)


if __name__ == '__main__':
    main()
