"""The wooden board without its tickets, by day and by night: `python board.py <outdir> [draft]`, in the landing kit's Blender venv, with KIT set to the kit's folder.

Sizes are px of the design and the same numbers as in site/css/home.css (`.board`): what stands at y = 0 lands on the page where the HTML expects it."""
import os, sys
sys.path[:0] = [os.path.join(os.environ["KIT"], "blender")]
import bpy
from kit import *
from still import start, still
from robots import YELLOW, BLUE, TOMATO, GREEN, CREAM, view

# `head` is the air above the beam, `tray` the room for tickets, `zone` the room under it where the robots walk, `plank` the stage they walk on
WIDE = dict(w=860, h=824, plank=30, head=96, beam=30, header=54, tray=350, zone=226, pitch=209, x0=12, frame=13)
PHONE = dict(w=380, h=476, plank=18, head=62, beam=16, header=48, tray=176, zone=132, pitch=92, x0=6, frame=6)
COLORS = [(TOMATO, "#f0452c"), (BLUE, "#2b55ea"), (YELLOW, "#f6b21a"), (GREEN, "#179a4e")]


def wood(c="#e2b27a"):
    return mat(c, .55, .1, 1.6, .35, 30, stretch=(1.2, 8, 8))


def board(g, night):
    u = lambda v: v / 100
    top = u(g["h"] - g["head"])            # the beam's upper edge
    under = top - u(g["beam"])             # the beam's lower edge, where the headers start
    body = under - u(g["header"])          # where the trays start
    foot = body - u(g["tray"])             # where they end, and the robots' room starts
    floor = foot - u(g["zone"])
    f, d = u(g["frame"]), u(70)
    oak, pale = wood(), wood("#f0d2a2")
    left, right = u(g["x0"]), u(g["x0"] + 4 * g["pitch"] + g["frame"])
    edge = u(g["w"] * .005)
    box((edge, -.14, under), (u(g["w"]) - edge, d + .05, top), oak, u(g["beam"]) * .45, segs=8)
    for i, (c, back) in enumerate(COLORS):
        a = left + i * u(g["pitch"]); b = a + u(g["pitch"]) + f
        box((a + f * .3, -.05, body), (b - f * .3, d, under - .005), mat(c, .42, .03, 3, .15, 30, spec=.45), u(g["header"]) * .24, segs=8)
        box((a + f * .5, d - .1, foot), (b - f * .5, d, body + .02), mat(back, .6, .05, 3, .1, 30), .01)
    for i in range(5):
        x = left + i * u(g["pitch"])
        box((x, 0, foot - f * .8), (x + f, d, body + .01), pale, f * .42, segs=6)
    for x in (left + f * .5, right - f * .5): cyl((x, d * .6, floor), f * .95, foot - floor + .2, oak, edge=.01, segs=40)
    box((edge * 4, -.62, floor - u(g["plank"])), (u(g["w"]) - edge * 4, d + .35, floor), pale, u(g["plank"]) * .4, segs=8)
    if night:
        bpy.context.scene.world.node_tree.nodes["Background"].inputs[0].default_value = (.35, .42, 1, 1)
        bpy.context.scene.world.node_tree.nodes["Background"].inputs[1].default_value = .4
        panel((right * .5, -3.6, top + 2.2), (right * .5, .3, body - 1), 3, 1.4, 620, "#ffc98a")
    else:
        sun((-.4, -.62, .9), 2.5, "#fff3e0", .22)
        panel((right + 2, -4, top + 1), (right / 2, 0, foot), 4, 4, 160, "#dfe8ff")
        bpy.context.scene.world.node_tree.nodes["Background"].inputs[1].default_value = .62


if __name__ == "__main__":
    out, draft = sys.argv[1], "draft" in sys.argv
    for name, g, k in (("wide", WIDE, 2), ("phone", PHONE, 2.5)):
        for night in (False, True):
            start(look=None)
            board(g, night)
            if draft: k = 1
            view(g["w"] / 100, g["h"] / 100, g["w"] / 200, 0, (round(g["w"] * k), round(g["h"] * k)), 2.2 if name == "wide" else 1.4)
            still(f"{out}/board-{name}{'-night' if night else ''}.png", 24 if draft else 128)
