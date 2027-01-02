"""The other toys of the page: `python props.py <outdir> [draft] [name...]`, in the landing kit's Blender venv, with KIT set to the kit's folder."""
import math, os, sys
sys.path[:0] = [os.path.join(os.environ["KIT"], "blender")]
import bpy
from mathutils import Matrix
from kit import *
from still import start, still
from board import wood
from robots import YELLOW, BLUE, TOMATO, GREEN, INK, CREAM, ball, clay, light, view


def paint(c):
    return mat(c, .42, .03, 3, .15, 30, spec=.45)


def ring(at, R, r, m, turn="X"):
    bpy.ops.mesh.primitive_torus_add(major_radius=R, minor_radius=r, major_segments=96, minor_segments=24, location=at, rotation=(math.pi / 2, 0, 0))
    o = bpy.context.object; o.data.materials.append(m); o.data.shade_smooth()
    return o


def keys():
    """Four keys on a rail, one for each robot. 5.6 x 2"""
    box((.1, -.1, 1.62), (5.5, .3, 1.92), wood(), .12, segs=8)
    for i, c in enumerate((YELLOW, BLUE, TOMATO, GREEN)):
        x, m = .82 + i * 1.32, paint(c)
        cyl((x, -.42, 1.7), .055, .5, wood("#f0d2a2"), "Y", edge=.02)
        T = Matrix.Translation((x, -.3, 1.72)) @ Matrix.Rotation((-.09, .05, -.04, .1)[i], 4, "Y") @ Matrix.Translation((-x, .3, -1.72))
        old = set(bpy.data.objects)
        if i == 1: box((x - .3, -.36, 1.12), (x + .3, -.22, 1.66), m, .09, segs=8)
        elif i == 2: ball((x - .15, -.29, 1.42), (.21, .08, .21), m); ball((x + .15, -.29, 1.42), (.21, .08, .21), m); box((x - .14, -.36, 1.2), (x + .14, -.22, 1.5), m, .06, segs=6)
        else: cyl((x, -.36, 1.4), .31, .14, m, "Y", edge=.06, segs=64)
        cyl((x, -.38, 1.42), .1, .18, paint(CREAM), "Y", edge=.02, segs=40)
        box((x - .065, -.35, .3), (x + .065, -.23, 1.2), m, .05, segs=6)
        for z, w in ((.34, (.24, .17, .24, .2)[i]), (.54, (.15, .24, .2, .24)[i])): box((x + .03, -.35, z), (x + .03 + w, -.23, z + .13), m, .04, segs=6)
        bpy.context.view_layer.update()
        for o in set(bpy.data.objects) - old: o.matrix_world = T @ o.matrix_world
    return 5.6, 2, 0


def printer():
    """It prints the API: paper comes out of the slot at its lower edge. 6.4 x 1.9"""
    box((.2, -.5, .12), (6.2, .7, 1.32), paint(BLUE), .2, segs=10)
    box((.55, -.56, .04), (5.85, -.3, .3), mat("#15131a", .7, 0), .08, segs=6)
    box((.42, -.62, .2), (5.98, -.3, .44), wood(), .1, segs=8)
    cyl((.9, .05, 1.42), .24, 4.6, wood("#f0d2a2"), "X", edge=.06, segs=64)
    for x in (.72, 5.5): box((x, -.2, 1.1), (x + .2, .3, 1.74), paint(YELLOW), .09, segs=8)
    cyl((5.7, .05, 1.42), .07, .34, wood(), "X", edge=.02); ball((6.1, .05, 1.42), .15, paint(TOMATO))
    for i, c in enumerate((TOMATO, YELLOW, GREEN)): cyl((.85 + i * .36, -.58, .82), .12, .12, paint(c), "Y", edge=.04, segs=48)
    for i in range(5): box((4.3 + i * .22, -.53, .66), (4.4 + i * .22, -.45, 1.0), mat("#1a3ccb", .6, 0), .03, segs=4)
    return 6.4, 1.9, 0


def chest():
    """One drawer, one lock: all of the data is in there. 4.2 x 2.6"""
    box((.2, -.55, .1), (4.0, 1, 2.35), wood(), .22, segs=10)
    box((.5, -.62, .4), (3.7, -.4, 2.05), paint(TOMATO), .16, segs=10)
    box((.85, -.68, 1.42), (2.35, -.58, 1.82), paint(CREAM), .07, segs=6)
    for x in (.5, 3.5): box((x - .2, -.45, 0), (x + .2, .6, .2), wood("#f0d2a2"), .08, segs=6)
    box((2.55, -1.06, .5), (3.55, -.68, 1.3), paint(YELLOW), .17, segs=10)
    tube([(2.77, -.86, 1.2), (2.77, -.86, 1.62), (3.05, -.86, 1.88), (3.33, -.86, 1.62), (3.33, -.86, 1.2)], .075, mat("#3a3547", .35, .03, spec=.6), res=8, fine=24)
    cyl((3.05, -1.09, .97), .11, .06, clay(INK), "Y", edge=.02, segs=40); box((3.0, -1.09, .68), (3.1, -1.03, .95), clay(INK), .03)
    ball((1.25, -.72, .88), (.14, .14, .14), wood("#f0d2a2"))
    return 4.2, 2.6, -.1


if __name__ == "__main__":
    out, draft = sys.argv[1], "draft" in sys.argv
    for f in [p for p in (keys, printer, chest) if p.__name__ in sys.argv] or (keys, printer, chest):
        start(look=None)
        w, h, z0 = f()
        light()
        k = 80 if draft else 200
        view(w, h, w / 2, z0, (round(w * k), round(h * k)), .9)
        still(f"{out}/{f.__name__}.png", 24 if draft else 128)
