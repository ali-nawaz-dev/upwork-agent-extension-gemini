#!/usr/bin/env python3
"""Generate placeholder PNG icons for the extension."""
import os, struct, zlib

def make_png(size, color=(110, 231, 183)):
    def chunk(name, data):
        c = zlib.crc32(name + data) & 0xffffffff
        return struct.pack('>I', len(data)) + name + data + struct.pack('>I', c)

    ihdr = struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0)
    rows = b''
    for y in range(size):
        row = b'\x00'
        for x in range(size):
            cx, cy = x - size/2, y - size/2
            r_sq = cx**2 + cy**2
            radius = size * 0.42
            if r_sq <= radius**2:
                row += bytes([color[0], color[1], color[2]])
            else:
                row += b'\x00\x00\x00'
        rows += row

    idat = zlib.compress(rows)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + 
            chunk(b'IDAT', idat) + chunk(b'IEND', b''))

os.makedirs('icons', exist_ok=True)
for size in [16, 48, 128]:
    with open(f'icons/icon{size}.png', 'wb') as f:
        f.write(make_png(size))
    print(f'Created icons/icon{size}.png')
