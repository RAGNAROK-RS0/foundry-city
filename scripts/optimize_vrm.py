#!/usr/bin/env python3
"""Downscale embedded VRM/GLB textures without touching the VRM rig or metadata.

Usage:
  python scripts/optimize_vrm.py <source_dir> <out_dir> <slug>:<source_filename> [<slug>:<source_filename> ...] [--max 512]

Why: VRoid CC0 samples ship 15-20 MB of 1024px PNG textures. Resizing images in
the GLB buffer keeps every accessor/material/VRM extension intact and brings the
six-operator payload down to a reasonable local-web size. No external deps
beyond Pillow.
"""
import io, json, os, struct, sys
from PIL import Image


def read_glb(path):
    b = open(path, 'rb').read()
    if b[:4] != b'glTF':
        raise ValueError(f'{path}: not a binary glTF')
    version, total = struct.unpack('<II', b[4:12])
    if version != 2 or total != len(b):
        raise ValueError(f'{path}: bad header v{version} len {total}!={len(b)}')
    off = 12
    chunks = []
    while off < len(b):
        clen, ctype = struct.unpack('<I4s', b[off:off + 8])
        chunks.append((ctype, b[off + 8:off + 8 + clen]))
        off += 8 + clen
    if len(chunks) < 2 or chunks[0][0] != b'JSON' or chunks[1][0] != b'BIN\x00':
        raise ValueError(f'{path}: expected JSON+BIN chunks')
    return json.loads(chunks[0][1].decode('utf-8')), chunks[1][1]


def write_glb(path, j, bin_data):
    js = json.dumps(j, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    js += b' ' * ((4 - len(js) % 4) % 4)
    bin_data += b'\x00' * ((4 - len(bin_data) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(bin_data)
    with open(path, 'wb') as f:
        f.write(b'glTF' + struct.pack('<II', 2, total))
        f.write(struct.pack('<I4s', len(js), b'JSON') + js)
        f.write(struct.pack('<I4s', len(bin_data), b'BIN\x00') + bin_data)


def optimize(src, dst, max_size=512):
    j, old_bin = read_glb(src)
    bvs = j.get('bufferViews', [])
    image_new = {}
    changed = 0
    for idx, im in enumerate(j.get('images', [])):
        bv_idx = im.get('bufferView')
        if bv_idx is None:
            continue
        bv = bvs[bv_idx]
        data = old_bin[bv.get('byteOffset', 0): bv.get('byteOffset', 0) + bv['byteLength']]
        mime = im.get('mimeType', '')
        if not mime.startswith('image/'):
            continue
        try:
            pil = Image.open(io.BytesIO(data))
            pil.load()
        except Exception as e:
            print(f'  ! image {idx} unreadable: {e}')
            continue
        w, h = pil.size
        if max(w, h) <= max_size:
            continue
        pil.thumbnail((max_size, max_size), Image.LANCZOS)
        out = io.BytesIO()
        if mime == 'image/png':
            has_alpha = pil.mode in ('RGBA', 'LA') or (pil.mode == 'P' and 'transparency' in pil.info)
            if not has_alpha:
                pil = pil.convert('RGB')
            pil.save(out, format='PNG', optimize=True)
            # PNG stays opaque where it can; alpha textures remain RGBA
        else:
            if pil.mode not in ('RGB', 'L'):
                pil = pil.convert('RGB')
            pil.save(out, format='JPEG', quality=86, optimize=True)
        image_new[bv_idx] = out.getvalue()
        changed += 1
    if not changed:
        out_bin = old_bin
    else:
        new_bin = bytearray()
        for i, bv in enumerate(bvs):
            data = image_new.get(i)
            if data is None:
                off = bv.get('byteOffset', 0)
                data = old_bin[off: off + bv['byteLength']]
            pad = (4 - len(new_bin) % 4) % 4
            if pad:
                new_bin += b'\x00' * pad
            bv['byteOffset'] = len(new_bin)
            bv['byteLength'] = len(data)
            new_bin += data
        out_bin = bytes(new_bin)
    if 'buffers' in j and j['buffers']:
        j['buffers'][0]['byteLength'] = len(out_bin)
        j['buffers'][0].pop('uri', None)
    write_glb(dst, j, out_bin)
    return len(old_bin), len(out_bin), changed


def main():
    args = sys.argv[1:]
    max_size = 512
    if '--max' in args:
        i = args.index('--max'); max_size = int(args[i + 1]); del args[i:i + 2]
    if len(args) < 3:
        print(__doc__); sys.exit(2)
    src_dir, out_dir = args[0], args[1]
    os.makedirs(out_dir, exist_ok=True)
    for spec in args[2:]:
        slug, fn = spec.split(':', 1)
        s = os.path.join(src_dir, fn); d = os.path.join(out_dir, slug + '.vrm')
        before, after, n = optimize(s, d, max_size)
        print(f'{slug}: {before:,} -> {after:,} bytes ({after/before:.1%}), {n} textures <= {max_size}px')


if __name__ == '__main__':
    main()
