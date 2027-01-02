"""The four clay robots, as one sprite strip each: `python robots.py <outdir> [draft] [name...]`, in the landing kit's Blender venv, with KIT set to the kit's folder.

Cells, in order: walk x4, carry x4 (arms up), stand, sit, wave. 1 unit is 100 px of the page, the floor is z = 0, the camera looks along +y."""
import math, os, sys
sys.path[:0] = [os.path.join(os.environ["KIT"], "blender")]
import bpy
from mathutils import Matrix, Vector
from kit import *
from still import start, still

YELLOW, BLUE, TOMATO, GREEN, INK, CREAM = "#ffbe12", "#2450f5", "#fb3f22", "#0f9a4a", "#1c1922", "#fff1da"
WALK = [(.85, 0), (.12, .05), (-.85, 0), (-.12, .05)]  # how far the left leg swings (radians), and how high the body is
CELL = (1.7, 1.9)


def clay(c, rough=.62):
    return mat(c, rough, .05, 3, .55, 9, spec=.4)


def ball(at, r, m, turn=None):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=28, radius=1)
    o = bpy.context.object
    o.matrix_world = Matrix.Translation(at) @ (turn or Matrix()) @ Matrix.Diagonal((*(r if isinstance(r, tuple) else (r, r, r)), 1))
    o.data.materials.append(m)
    o.data.shade_smooth()
    return o


def eye(x, z, y, r, look=(.12, 0), lid=None, tilt=0):
    """A white ball with a pupil, looking a little to the side; `lid` is a clay eyelid, 0 open to 1 closed."""
    ball((x, y, z), (r, r * .62, r), mat("#fffdf6", .25, 0, spec=.5))
    px, pz = x + look[0] * r, z + look[1] * r
    ball((px, y - r * .42, pz), (r * .5, r * .26, r * .52), mat(INK, .15, 0, spec=.6))
    ball((px - r * .18, y - r * .66, pz + r * .2), r * .12, mat("#ffffff", .3, 0, emit=1))
    if lid:
        m, k = lid
        o = ball((x, y, z), (r * 1.13, r * .78, r * 1.13), m, Matrix.Rotation(tilt, 4, "Y"))
        bpy.ops.object.select_all(action="DESELECT")
        bm = bmesh.new(); bm.from_mesh(o.data)
        bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, .95 - 1.3 * k), plane_no=(0, 0, 1), clear_inner=True)
        bm.to_mesh(o.data)
        s = o.modifiers.new("s", "SOLIDIFY"); s.thickness = .07


def leg(x, hip, swing, m, boot, w=.075, sit=False):
    if sit:  # dangling over an edge
        knee = Vector((x * 1.1, -.3, hip + .02)); foot = Vector((x * 1.15 + swing * .1, -.36 - swing * .12, hip - .3))
        tube([(x, 0, hip), knee, foot], w, m, res=6, fine=16)
        ball(foot + Vector((0, -.06, -.02)), (.125, .175, .1), boot)
        return
    foot = Vector((x, -math.sin(swing) * hip * 1.05, .08 + max(0, -swing) * .09))
    knee = (Vector((x, 0, hip)) + foot) / 2 + Vector((0, -.05, .01))
    tube([(x, 0, hip), knee, foot], w, m, res=6, fine=16)
    ball(foot + Vector((0, -.06, 0)), (.125, .18, .1), boot, Matrix.Rotation(-swing * .5, 4, "X"))


def arm(x, sh, pose, swing, m, hand, w=.06, reach=1.3):
    s = 1 if x > 0 else -1
    if pose == "carry":
        end = Vector((x + s * .1, -.02, reach))
        mid = Vector((x + s * .17, -.06, (sh + reach) / 2))
    elif pose == "wave" and s > 0:
        end = Vector((x + .2, -.18, sh + .42)); mid = Vector((x + .24, -.08, sh + .04))
    elif pose == "sit":
        end = Vector((x + s * .1, -.16, sh - .3)); mid = Vector((x + s * .17, .0, sh - .14))
    else:
        end = Vector((x + s * .1, math.sin(swing) * .28 - .05, sh - .3)); mid = Vector((x + s * .13, math.sin(swing) * .08, sh - .14))
    tube([(x - s * .05, 0, sh), mid, end], w, m, res=6, fine=16)
    ball(end, w * 1.75, hand)
    thumb = Vector((-s * w * 1.3, -w * .8, w * .6))
    ball(end + thumb, w * .75, hand)


def pip(pose, sw):
    """An egg with one big eye."""
    y, d = clay(YELLOW), clay(INK)
    for s in (-1, 1): leg(s * .15, .3, s * sw, d, clay(TOMATO), sit=pose == "sit")
    spin([(0, .22), (.2, .235), (.33, .34), (.385, .52), (.37, .74), (.3, .93), (.17, 1.05), (0, 1.09)], (0, 0, 0), y, 64, round=6)
    spin([(.386, .44), (.402, .46), (.404, .5), (.39, .52)], (0, 0, 0), clay(CREAM), 64, round=3)
    eye(0, .76, -.27, .2, (.12, .05), (y, .1))
    tube([(-.05, -.34, .565), (.03, -.36, .545), (.1, -.335, .58)], .013, d)
    tube([(0, 0, 1.05), (-.02, 0, 1.17), (.03, 0, 1.25)], .022, d); ball((.03, 0, 1.28), .07, clay(TOMATO))
    for s in (-1, 1): arm(s * .36, .62, pose, -s * sw, y, clay(TOMATO), reach=1.34)


def bram(pose, sw):
    """A crate with a small head and big fists."""
    b, d, c = clay(BLUE), clay(INK), clay(CREAM)
    for s in (-1, 1): leg(s * .2, .3, s * sw, d, clay(YELLOW), .09, sit=pose == "sit")
    box((-.43, -.26, .24), (.43, .26, .8), b, .13, segs=8)
    box((-.25, -.3, .4), (.25, -.2, .66), c, .05, segs=6)
    for i, k in enumerate((TOMATO, YELLOW, GREEN)): ball((-.14 + i * .14, -.3, .53), (.045, .03, .045), clay(k))
    cyl((0, 0, .76), .13, .1, d, edge=.03)
    box((-.29, -.22, .84), (.29, .22, 1.18), b, .11, segs=8)
    for s in (-1, 1): eye(s * .125, 1.05, -.2, .088, (.2, 0))
    box((-.15, -.25, .885), (.15, -.19, .945), c, .025, segs=4)
    for i in (-1, 0, 1): box((i * .07 - .007, -.256, .89), (i * .07 + .007, -.24, .94), d, .003)
    for s in (-1, 1): cyl((s * .29 - (.05 if s < 0 else 0), 0, 1.02), .075, .05, clay(YELLOW), "X", edge=.02)
    for s in (-1, 1): arm(s * .43, .68, pose, -s * sw, b, clay(YELLOW), .08, 1.33)


def nori(pose, sw):
    """A tall tube that looks around with two eyes on stalks."""
    t, d, c = clay(TOMATO), clay(INK), clay(CREAM)
    for s in (-1, 1): leg(s * .12, .4, s * sw, d, clay(BLUE), .06, sit=pose == "sit")
    spin([(0, .32), (.17, .325), (.25, .38), (.262, .5), (.262, .88), (.24, 1.0), (.15, 1.06), (0, 1.07)], (0, 0, 0), t, 64, round=5)
    for z in (.5, .58): spin([(.258, z - .022), (.28, z - .012), (.28, z + .012), (.258, z + .022)], (0, 0, 0), c, 64, round=3)
    for s, h in ((-1, 1.2), (1, 1.27)):
        tube([(s * .09, 0, 1.0), (s * .125, 0, h - .06), (s * .13, 0, h)], .045, t)
        ball((s * .135, 0, h), .125, t); eye(s * .135, h, -.06, .105, (.15, .05))
    tube([(-.07, -.262, .8), (0, -.275, .765), (.08, -.258, .8)], .015, d)
    for s in (-1, 1): arm(s * .25, .74, pose, -s * sw, t, clay(BLUE), .05, 1.36)


def tuck(pose, sw):
    """The reviewer: a dome with glasses and a moustache."""
    g, d, c = clay(GREEN), clay(INK), clay(CREAM)
    for s in (-1, 1): leg(s * .19, .28, s * sw, d, clay(YELLOW), .085, sit=pose == "sit")
    spin([(0, .22), (.3, .225), (.43, .28), (.46, .4), (.455, .58), (.43, .68)], (0, 0, 0), c, 64, round=5)
    spin([(.47, .56), (.5, .59), (.5, .64), (.455, .76), (.36, .93), (.2, 1.04), (0, 1.07)], (0, 0, 0), g, 64, round=5)
    cyl((0, 0, 1.04), .1, .07, clay(TOMATO), edge=.03)
    for s in (-1, 1):
        eye(s * .165, .74, -.4, .125, (.1, -.05), (g, .42))
        bpy.ops.mesh.primitive_torus_add(major_radius=.15, minor_radius=.026, major_segments=64, minor_segments=16, location=(s * .165, -.47, .74), rotation=(math.pi / 2, 0, 0))
        bpy.context.object.data.materials.append(clay(YELLOW)); bpy.context.object.data.shade_smooth()
    tube([(-.02, -.5, .76), (.02, -.5, .76)], .022, clay(YELLOW))
    for s in (-1, 1): ball((s * .1, -.47, .5), (.125, .05, .05), d, Matrix.Rotation(s * .35, 4, "Y"))
    for s in (-1, 1): arm(s * .44, .5, pose, -s * sw, g, clay(YELLOW), .07, 1.33)


def pose(who, cell, tx=0):
    """Builds one robot in the pose of a sprite cell, standing at x = tx."""
    kind = "walk" if cell < 4 else "carry" if cell < 8 else ("stand", "sit", "wave")[cell - 8]
    sw, up = WALK[cell % 4] if cell < 8 else (.35 if kind == "sit" else 0, 0)
    old = set(bpy.data.objects)
    who(kind, sw)
    turn = {"walk": 1.05, "carry": .8, "stand": .3, "sit": .12, "wave": .2}[kind]
    M = Matrix.Translation((tx, 0, up + (.14 if kind == "sit" else 0))) @ Matrix.Rotation(turn, 4, "Z") @ Matrix.Rotation(-.05 if kind == "walk" else 0, 4, "X")
    bpy.context.view_layer.update()
    for o in set(bpy.data.objects) - old: o.matrix_world = M @ o.matrix_world


def light():
    sun((-.45, -.75, .95), 2.6, "#fff3e0", .25)
    panel((3, -3, 2), (0, 0, .7), 3, 3, 60, "#dfe8ff")
    panel((-1, 3, 3), (0, 0, .8), 3, 2, 90, "#ffffff")
    bpy.context.scene.world.node_tree.nodes["Background"].inputs[1].default_value = .62


def view(w, h, cx=0, z0=0, size=(0, 0), up=1.6):
    """A far camera that looks straight ahead: what stands at y = 0 keeps its page size, and the floor still shows."""
    far, c = 14, z0 + h / 2
    return camera((cx, -far, c + up), 0, 0, 2 * math.degrees(math.atan(h / 2 / far)), (0, -up / h), size)


ALL = [pip, bram, nori, tuck]
if __name__ == "__main__":
    out, draft = sys.argv[1], "draft" in sys.argv
    for who in [w for w in ALL if w.__name__ in sys.argv] or ALL:
        start(look=None)
        n = 11
        for i in range(n): pose(who, i, i * CELL[0])
        light()
        px = 70 if draft else 240
        for i in range(n):  # a camera per cell keeps them all straight on
            view(*CELL, cx=i * CELL[0], z0=-.2, size=(px, round(px * CELL[1] / CELL[0])))
            still(f"{out}/{who.__name__}-{i:02d}.png", 16 if draft else 96)
