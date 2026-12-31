"""Reader for .kn5 model files: pictures, materials and meshes in world position."""
import mmap
import struct

import numpy as np


def load(p, tex=False, full=False):
    """Returns version, textures, materials, meshes, bytes left over.

    `tex` keeps the picture bytes. `full` adds normals, draw distances and the parent matrix of each mesh.
    """
    with open(p, 'rb') as f:
        b = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
    o = 0

    def I():
        nonlocal o
        v = struct.unpack_from('<i', b, o)[0]
        o += 4
        return v

    def St():
        nonlocal o
        n = I()
        if n < 0 or n > 4096:
            raise ValueError('bad string %d at %d' % (n, o))
        v = b[o:o + n].decode('utf8', 'replace')
        o += n
        return v

    if b[:6] != b'sc6969':
        raise ValueError('not kn5')
    o = 6
    ver = I()
    if ver > 5:
        I()
    T = {}
    for _ in range(I()):
        k = I()
        if k == 0:
            continue
        n = St()
        s = I()
        T[n] = b[o:o + s] if tex else s
        o += s
    M = []
    for _ in range(I()):
        n = St()
        sh = St()
        blend, test = b[o], b[o + 1]
        o += 2
        depth = 0
        if ver > 4:
            depth = I()
        pr, vec = {}, {}
        for _ in range(I()):
            k = St()
            pr[k] = struct.unpack_from('<f', b, o)[0]
            vec[k] = struct.unpack_from('<3f', b, o + 12)
            o += 40
        sm = {}
        for _ in range(I()):
            k = St()
            I()
            sm[k] = St()
        M.append(dict(name=n, shader=sh, props=pr, vec=vec, tex=sm, blend=blend, test=test, depth=depth))
    out, nodes = [], []

    def node(m, path):
        nonlocal o
        t = I()
        n = St()
        c = I()
        act = b[o]
        o += 1
        if t == 1:
            m = np.frombuffer(b, '<f4', 16, o).reshape(4, 4).astype(float) @ m
            o += 64
            nodes.append((path + '/' + n, m))
        elif t in (2, 3):
            shadow, vis, clear = b[o], b[o + 1], b[o + 2]
            o += 3
            bones = []
            if t == 3:
                for _ in range(I()):
                    q = St()
                    bones.append((q, np.frombuffer(b, '<f4', 16, o).reshape(4, 4).astype(float)))
                    o += 64
            nv = I()
            st = 11 if t == 2 else 19
            v = np.frombuffer(b, '<f4', nv * st, o).reshape(nv, st)
            o += nv * st * 4
            ni = I()
            ix = np.frombuffer(b, '<u2', ni, o)
            o += ni * 2
            mat = I()
            I()
            near, far = struct.unpack_from('<2f', b, o)
            o += 8
            rend = 1
            if t == 2:
                o += 16
                rend = b[o]
                o += 1
            P = np.c_[v[:, :3], np.ones(nv)] @ m
            q = dict(name=n, path=path, mat=mat, v=P[:, :3], uv=v[:, 6:8].copy(), i=ix.reshape(-1, 3).astype(int), vis=vis, rend=rend, act=act)
            if full:
                N = v[:, 3:6] @ np.linalg.inv(m[:3, :3]).T if abs(np.linalg.det(m[:3, :3])) > 1e-12 else v[:, 3:6].astype(float)
                q.update(n=N / np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9), near=near, far=far, shadow=shadow, clear=clear, m=m, bones=bones, w=v[:, 11:19].copy() if t == 3 else None)
            out.append(q)
        for _ in range(c):
            node(m, path + '/' + n)

    node(np.eye(4), '')
    if full:
        return ver, T, M, out, nodes
    return ver, T, M, out, len(b) - o
