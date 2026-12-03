import os
import json
import math
import glob
import subprocess
import bpy
import bmesh
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
SHOTS_DIR = os.path.join(REPO_ROOT, "shots")
os.makedirs(SHOTS_DIR, exist_ok=True)

LINE_COLORS = {
    "red": "#B51D1E",
    "blue": "#144B8A",
    "green": "#156636",
    "amber": "#C47408",
    "purple": "#5E2682",
    "teal": "#0A6466",
}

# Load the contiguous 12-district built transit core (x in 2..4, y in 0..4)
# Accepted community districts: d005, d006, d015, d021, d027, d028, d029, d032, d033
# plus founding hubs d001, d002, d003
districts = []
for fn in sorted(glob.glob(os.path.join(REPO_ROOT, "districts", "d*.json"))):
    d = json.load(open(fn))
    did = d["id"]
    item = json.load(open(os.path.join(REPO_ROOT, "desk", "items", f"{did}.json")))
    sp = item["spec"]
    gx, gy = sp["grid_x"], sp["grid_y"]
    if 2 <= gx <= 4 and 0 <= gy <= 3:
        d["grid_x"] = gx
        d["grid_y"] = gy
        d["grid_size"] = sp.get("grid_size", 24)
        d["portals"] = sp["portals"]
        districts.append(d)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

# Cycles Metal GPU
scene.render.engine = "CYCLES"
prefs = bpy.context.preferences.addons["cycles"].preferences
try:
    prefs.compute_device_type = "METAL"
    prefs.get_devices()
    has_gpu = False
    for d in prefs.devices:
        if d.type == "METAL":
            d.use = True
            has_gpu = True
        else:
            d.use = False
    scene.cycles.device = "GPU" if has_gpu else "CPU"
except Exception:
    scene.cycles.device = "CPU"

scene.cycles.samples = 112
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 8
scene.cycles.diffuse_bounces = 4
scene.cycles.glossy_bounces = 4

scene.view_settings.view_transform = "AgX"
try:
    scene.view_settings.look = "AgX - Medium High Contrast"
except Exception:
    scene.view_settings.look = "None"
scene.view_settings.exposure = -1.15

scene.render.resolution_x = 1600
scene.render.resolution_y = 1200
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "JPEG"
scene.render.image_settings.quality = 94


def srgb_to_linear(hex_str):
    h = hex_str.lstrip("#")
    r, g, b = [int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]
    def conv(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (conv(r), conv(g), conv(b), 1.0)


def make_mat(name, hex_color, roughness=0.45, metallic=0.0, coat=0.0, coat_rough=0.12, bump_scale=0.0, bump_str=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = srgb_to_linear(hex_color)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = coat_rough
    if bump_scale > 0 and bump_str > 0:
        tc = nt.nodes.new("ShaderNodeTexCoord")
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = bump_scale
        noise.inputs["Detail"].default_value = 6.0
        nt.links.new(tc.outputs["Object"], noise.inputs["Vector"])
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = bump_str
        bump.inputs["Distance"].default_value = 0.0004
        nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


# Materials: tactile architectural tabletop transit relief map
mat_table = make_mat("TableDarkOak", "#2E251E", roughness=0.58, bump_scale=40.0, bump_str=0.06)
mat_walnut = make_mat("WalnutFrame", "#4A3220", roughness=0.42, coat=0.18, coat_rough=0.30, bump_scale=35.0, bump_str=0.05)
mat_tile = make_mat("LimestoneTile", "#D6CEBC", roughness=0.72, bump_scale=180.0, bump_str=0.05)
mat_tile_empty = make_mat("HarborBasinTile", "#3E5866", roughness=0.22, coat=0.55, coat_rough=0.10, bump_scale=90.0, bump_str=0.02)
mat_grout = make_mat("GroutSlate", "#BFB8A8", roughness=0.78)
mat_brass = make_mat("PolishedBrass", "#D6A844", roughness=0.20, metallic=1.0)
mat_ivory = make_mat("StationIvory", "#F6F3EC", roughness=0.28, coat=0.35, coat_rough=0.12)
mat_sleeper = make_mat("TrackBed", "#D5CEBE", roughness=0.62)

line_mats = {
    k: make_mat(f"Enamel_{k}", v, roughness=0.22, coat=0.75, coat_rough=0.08)
    for k, v in LINE_COLORS.items()
}


def add_box(name, size, loc, mat, bevel=0.0008, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = size
    bpy.ops.object.transform_apply(scale=True)
    if bevel > 0:
        m = obj.modifiers.new("Bevel", "BEVEL")
        m.width = bevel
        m.segments = 3
    obj.data.materials.append(mat)
    return obj


def add_cyl(name, r, h, loc, mat, verts=28):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=h, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    bpy.ops.object.shade_smooth()
    obj.data.materials.append(mat)
    return obj


# World scaling: each district tile is 24 grid units = 0.096 m (4mm per unit)
# 3 cols (x=2..4) x 4 rows (y=0..3) => 0.288 m wide x 0.384 m deep
TILE_SIZE = 0.096
UNIT = TILE_SIZE / 24.0
TILE_H = 0.008
MAP_W = 3 * TILE_SIZE
MAP_D = 4 * TILE_SIZE

# Map center offset so (gx=3, gy=1.5) sits near origin
def to_world(gx, gy, lx, ly):
    # gx in {2,3,4}, gy in {0,1,2,3}, lx,ly in [0..24]
    wx = ((gx - 2) * 24 + lx) * UNIT - MAP_W / 2.0
    wy = MAP_D / 2.0 - ((gy - 0) * 24 + ly) * UNIT
    return (wx, wy)


def portal_local(p, gs=24):
    if p["side"] == "N":
        return (p["pos"], 0)
    if p["side"] == "S":
        return (p["pos"], gs)
    if p["side"] == "W":
        return (0, p["pos"])
    return (gs, p["pos"])


# Studio table beneath the framed architectural relief model
add_box("StudioTable", (1.2, 1.1, 0.02), (0, 0, -0.014), mat_table, bevel=0.0)

# Recessed backing slab + walnut exhibition frame
add_box("BaseSlab", (MAP_W + 0.004, MAP_D + 0.004, 0.004), (0, 0, -0.002), mat_grout, bevel=0.0005)
frame_w = 0.015
frame_h = 0.014
add_box("FrameN", (MAP_W + 2 * frame_w, frame_w, frame_h), (0, MAP_D / 2 + frame_w / 2, frame_h / 2 - 0.004), mat_walnut, bevel=0.0014)
add_box("FrameS", (MAP_W + 2 * frame_w, frame_w, frame_h), (0, -MAP_D / 2 - frame_w / 2, frame_h / 2 - 0.004), mat_walnut, bevel=0.0014)
add_box("FrameW", (frame_w, MAP_D, frame_h), (-MAP_W / 2 - frame_w / 2, 0, frame_h / 2 - 0.004), mat_walnut, bevel=0.0014)
add_box("FrameE", (frame_w, MAP_D, frame_h), (MAP_W / 2 + frame_w / 2, 0, frame_h / 2 - 0.004), mat_walnut, bevel=0.0014)

# Brass corner inlay brackets on walnut frame
for sx in (-1, 1):
    for sy in (-1, 1):
        add_box(f"Bracket_{sx}_{sy}", (0.018, 0.018, 0.0008), (sx * (MAP_W / 2 + frame_w * 0.5), sy * (MAP_D / 2 + frame_w * 0.5), frame_h - 0.0038), mat_brass, bevel=0.0002)

# District tiles (built limestone relief tiles vs recessed harbor water bay at (2,3))
built_cells = {(d["grid_x"], d["grid_y"]) for d in districts}
for gx in range(2, 5):
    for gy in range(0, 4):
        cx, cy = to_world(gx, gy, 12, 12)
        if (gx, gy) in built_cells:
            add_box(f"Tile_{gx}_{gy}", (TILE_SIZE - 0.0014, TILE_SIZE - 0.0014, TILE_H), (cx, cy, TILE_H / 2), mat_tile, bevel=0.0009)
            # Subtle brass border hairline inset
            for k, (sx, sy, ox, oy) in enumerate([
                (TILE_SIZE - 0.006, 0.0005, 0, (TILE_SIZE - 0.006) / 2),
                (TILE_SIZE - 0.006, 0.0005, 0, -(TILE_SIZE - 0.006) / 2),
                (0.0005, TILE_SIZE - 0.006, (TILE_SIZE - 0.006) / 2, 0),
                (0.0005, TILE_SIZE - 0.006, -(TILE_SIZE - 0.006) / 2, 0),
            ]):
                add_box(f"GridLine_{gx}_{gy}_{k}", (sx, sy, 0.0002), (cx + ox, cy + oy, TILE_H + 0.00005), mat_sleeper, bevel=0.0)
        else:
            # Recessed slate-blue harbor basin tile at (2,3)
            add_box(f"Harbor_{gx}_{gy}", (TILE_SIZE - 0.0014, TILE_SIZE - 0.0014, TILE_H * 0.65), (cx, cy, TILE_H * 0.325), mat_tile_empty, bevel=0.0006)

# Line vertical stacking slightly staggered (0.15mm) only where needed, all gleaming raised enamel rails!
LINE_Z_OFF = {"red": 0.0000, "blue": 0.0002, "amber": 0.0004, "green": 0.0001, "purple": 0.0003, "teal": 0.0005}
RAIL_R = 0.00205
BASE_Z = TILE_H + 0.0018

# Build all raised enamel transit tracks and physical brass+ivory station markers from the real accepted districts!
for d in districts:
    did = d["id"]
    gx, gy = d["grid_x"], d["grid_y"]
    gs = d["grid_size"]

    # Node lookup: stations + border portals
    nodes = {}
    station_lines = {}
    for s in d["stations"]:
        nodes[s["id"]] = to_world(gx, gy, s["x"], s["y"])
        station_lines[s["id"]] = set()
    for p in d["portals"]:
        px, py = portal_local(p, gs)
        nodes[p["id"]] = to_world(gx, gy, px, py)

    # Raised enamel track segments (rounded bar + subtle shadow plinth underneath)
    for si, seg in enumerate(d["segments"]):
        a_id, b_id, line = seg["from"], seg["to"], seg["line"]
        if a_id in station_lines:
            station_lines[a_id].add(line)
        if b_id in station_lines:
            station_lines[b_id].add(line)
        ax, ay = nodes[a_id]
        bx, by = nodes[b_id]
        z = BASE_Z + LINE_Z_OFF.get(line, 0.0)

        # Smooth 3D enamel rail tube with rounded endcaps
        cd = bpy.data.curves.new(f"Rail_{did}_{si}", type="CURVE")
        cd.dimensions = "3D"
        cd.bevel_depth = RAIL_R
        cd.bevel_resolution = 8
        cd.use_fill_caps = True
        sp = cd.splines.new("POLY")
        sp.points.add(1)
        sp.points[0].co = (ax, ay, z, 1.0)
        sp.points[1].co = (bx, by, z, 1.0)
        robj = bpy.data.objects.new(f"Rail_{did}_{si}", cd)
        bpy.context.collection.objects.link(robj)
        robj.data.materials.append(line_mats[line])

        # Subtle sculpted ballast/bed ridge underneath rail
        dx, dy = bx - ax, by - ay
        L = math.hypot(dx, dy)
        if L > 1e-5:
            ang = math.atan2(dy, dx)
            add_box(f"Bed_{did}_{si}", (L, RAIL_R * 2.1, 0.0014), ((ax + bx) / 2, (ay + by) / 2, TILE_H + 0.0007), mat_sleeper, bevel=0.0002, rot=(0, 0, ang))

    # Physical station pins (interchange hubs get taller double-ringed brass & ivory markers)
    for s in d["stations"]:
        sx, sy = nodes[s["id"]]
        n_lines = len(station_lines[s["id"]])
        is_hub = n_lines >= 2
        if is_hub:
            # Polished brass interchange ring + raised ivory cap + inner brass pip
            add_cyl(f"HubRing_{did}_{s['id']}", 0.0036, 0.0038, (sx, sy, TILE_H + 0.0019), mat_brass, verts=32)
            add_cyl(f"HubCap_{did}_{s['id']}", 0.0026, 0.0044, (sx, sy, TILE_H + 0.0022), mat_ivory, verts=32)
            add_cyl(f"HubPip_{did}_{s['id']}", 0.0010, 0.0049, (sx, sy, TILE_H + 0.00245), mat_brass, verts=20)
        else:
            # Clean enamel/ivory stop button with subtle brass collar
            add_cyl(f"StopRim_{did}_{s['id']}", 0.0023, 0.0028, (sx, sy, TILE_H + 0.0014), mat_brass, verts=24)
            add_cyl(f"StopCap_{did}_{s['id']}", 0.0017, 0.0033, (sx, sy, TILE_H + 0.00165), mat_ivory, verts=24)

# Warm architectural exhibition gallery lighting
world = bpy.data.worlds.new("GalleryWorld")
scene.world = world
world.use_nodes = True
bg = world.node_tree.nodes["Background"]
bg.inputs["Color"].default_value = srgb_to_linear("#26221D")
bg.inputs["Strength"].default_value = 0.22


def add_area_light(name, loc, target, energy, sx, sy, color):
    ld = bpy.data.lights.new(name, type="AREA")
    ld.energy = energy
    ld.shape = "RECTANGLE"
    ld.size = sx
    ld.size_y = sy
    ld.color = color
    lo = bpy.data.objects.new(name, ld)
    bpy.context.collection.objects.link(lo)
    lo.location = loc
    lo.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    return lo


# Raking museum gallery warm key light from left-front to cast crisp sculptural rail shadows
add_area_light("GalleryKey", (-0.42, -0.30, 0.34), (0.01, -0.01, 0.01), 24.0, 0.45, 0.32, (1.0, 0.94, 0.85))
# Cool skylight fill from right
add_area_light("GalleryFill", (0.48, -0.10, 0.36), (0.01, -0.01, 0.01), 8.5, 0.45, 0.35, (0.82, 0.91, 1.0))
# Crisp rim light from back to catch glossy enamel rail tops and brass interchange collars
add_area_light("GalleryRim", (0.05, 0.44, 0.24), (0.01, -0.01, 0.01), 14.0, 0.48, 0.16, (1.0, 0.96, 0.90))

# Camera: sweeping 3/4 architectural model perspective focusing on the dense downtown interchange core (d002/d027/d028/d032/d033/d029)
cam_data = bpy.data.cameras.new("MapCam")
cam_data.lens = 68.0
cam_data.dof.use_dof = True
cam_data.dof.aperture_fstop = 8.0
cam_obj = bpy.data.objects.new("MapCam", cam_data)
bpy.context.collection.objects.link(cam_obj)
scene.camera = cam_obj

cam_pos = Vector((0.125, -0.320, 0.250))
cam_target = Vector((0.018, -0.018, 0.010))
cam_obj.location = cam_pos
cam_obj.rotation_euler = (cam_target - cam_pos).to_track_quat("-Z", "Y").to_euler()
cam_data.dof.focus_distance = (cam_target - cam_pos).length

blend_path = os.path.join(SCRIPT_DIR, "cover.blend")
bpy.ops.wm.save_as_mainfile(filepath=blend_path, compress=True)

cover_path = os.path.join(SHOTS_DIR, "cover.jpg")
scene.render.filepath = cover_path
bpy.ops.render.render(write_still=True)

small_path = os.path.join(SHOTS_DIR, "cover-small.jpg")
subprocess.run(["sips", "-z", "600", "800", "-s", "format", "jpeg", "-s", "formatOptions", "90", cover_path, "--out", small_path], check=True)
print(f"Rendered {cover_path} and {small_path}")
