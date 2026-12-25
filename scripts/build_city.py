"""Build the FOUNDRY VILLAGE GLB + parts manifest in Blender (headless).

Run:
  "C:/Program Files/Blender Foundation/Blender 5.2/blender.exe" -b -P scripts/build_city.py
  ... -P scripts/build_city.py -- --preview <out.png>     (optional reference render)

Outputs:
  model-src/foundry-city.raw.glb                 (uncompressed; compress with `npm run compress`)
  public/models/foundry-city-parts-manifest.json         (schema foundry-city-parts/2)

Authoring space (Blender): X = east(+)/west(-), Y = depth (front = -Y), Z = up.
glTF export is Y-up, so Three coordinates = [x, z, -y]. The 30 part pivots below are the
Three-space guide positions converted to Blender, so GLB node translations equal manifest
`original` exactly. One mesh node per part at scene root; no cameras/lights/empties exported.
"""
import bpy
import bmesh
import json
import math
import os
import sys
from datetime import datetime, timezone
from mathutils import Matrix, Vector

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_RAW = os.path.join(ROOT, 'model-src', 'foundry-city.raw.glb')
OUT_MANIFEST = os.path.join(ROOT, 'public', 'models', 'foundry-city-parts-manifest.json')
os.makedirs(os.path.dirname(OUT_RAW), exist_ok=True)
os.makedirs(os.path.dirname(OUT_MANIFEST), exist_ok=True)

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
PREVIEW = None
if '--preview' in ARGS:
    i = ARGS.index('--preview')
    PREVIEW = ARGS[i + 1] if i + 1 < len(ARGS) else os.path.join(ROOT, 'team', 'runs', '2026-12-24-foundry-city', 'env-preview.png')
QA_DIR = None
if '--qa-dir' in ARGS:
    i = ARGS.index('--qa-dir')
    QA_DIR = ARGS[i + 1] if i + 1 < len(ARGS) else os.path.join(ROOT, 'qa-v3a')

# ---------------------------------------------------------------- scene reset
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete(use_global=False)
for coll in list(bpy.data.collections):
    if coll.name != 'Collection':
        bpy.data.collections.remove(coll)
for me in list(bpy.data.meshes):
    if me.users == 0:
        bpy.data.meshes.remove(me)
for ma in list(bpy.data.materials):
    bpy.data.materials.remove(ma)
scene = bpy.context.scene


def rad(d):
    return math.radians(d)


# ---------------------------------------------------------------- materials
def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_linear(h):
    h = h.lstrip('#')
    return tuple(srgb_to_linear(int(h[i:i + 2], 16) / 255.0) for i in (0, 2, 4))


_mats = {}
BEVEL_POLICY = None  # 'city' trims bevels + ring segments on V3 parts only (existing 30 stay exact)


def material(name, base_hex, metallic=0.5, roughness=0.4, emission_hex=None, emission_strength=0.0, double_sided=False):
    if name in _mats:
        return _mats[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = not double_sided
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    r, g, b = hex_linear(base_hex)
    bsdf.inputs['Base Color'].default_value = (r, g, b, 1)
    bsdf.inputs['Metallic'].default_value = metallic
    bsdf.inputs['Roughness'].default_value = roughness
    if emission_hex:
        er, eg, eb = hex_linear(emission_hex)
        if 'Emission Color' in bsdf.inputs:
            bsdf.inputs['Emission Color'].default_value = (er, eg, eb, 1)
            bsdf.inputs['Emission Strength'].default_value = emission_strength
        elif 'Emission' in bsdf.inputs:
            bsdf.inputs['Emission'].default_value = (er, eg, eb, 1)
            bsdf.inputs['Emission Strength'].default_value = emission_strength
    _mats[name] = m
    return m


# palette: near-black / graphite / cold steel + red emissive primary, amber + muted teal minor
M = {
    'graphite': material('M_Graphite', '#21262b', 0.72, 0.42),
    'dark': material('M_DarkMetal', '#0d1013', 0.62, 0.46),
    'steel': material('M_Steel', '#727c84', 0.90, 0.30),
    'steeldark': material('M_SteelDark', '#414a51', 0.85, 0.38),
    'basalt': material('M_Basalt', '#24282c', 0.08, 0.86),
    'pad': material('M_Pad', '#121518', 0.15, 0.80),
    'tile': material('M_Tile', '#2d3237', 0.20, 0.72),
    'rim': material('M_Rim', '#30363b', 0.18, 0.78),
    'rubber': material('M_Rubber', '#08090a', 0.02, 0.90),
    'glass': material('M_Glass', '#0a0f13', 0.35, 0.08),
    'redarmor': material('M_RedArmor', '#4a1016', 0.55, 0.40),
    'hazard': material('M_Hazard', '#c9862f', 0.25, 0.50),
    'dish': material('M_DishSteel', '#6a737a', 0.90, 0.34, double_sided=True),
    # emissive family — names are the app pulse contract (`M_Emissive_Red*` pulses)
    'em_red': material('M_Emissive_Red', '#ff2f3f', 0.10, 0.35, '#ff2f3f', 3.4),
    'em_redhot': material('M_Emissive_RedHot', '#ff3b48', 0.10, 0.30, '#ff3b48', 6.0),
    'em_amber': material('M_Emissive_Amber', '#ffb15c', 0.10, 0.35, '#ffb15c', 2.2),
    'em_teal': material('M_Emissive_Teal', '#5fb7ae', 0.10, 0.35, '#5fb7ae', 1.8),
    'em_cool': material('M_Emissive_Cool', '#b9d6e2', 0.10, 0.35, '#b9d6e2', 1.6),
}


# ---------------------------------------------------------------- primitive helpers
def _finish(obj, mat, smooth='none', bevel=0.0, segments=2):
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    if smooth == 'all':
        for p in obj.data.polygons:
            p.use_smooth = True
    elif smooth == 'sides':
        for p in obj.data.polygons:
            p.use_smooth = len(p.vertices) <= 4
    if mat:
        obj.data.materials.append(mat)
    if bevel and bevel > 0:
        mod = obj.modifiers.new('Bevel', 'BEVEL')
        mod.width = bevel
        mod.segments = segments
        mod.limit_method = 'ANGLE'
        mod.angle_limit = rad(40)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=mod.name)
    return obj


def box(sx, sy, sz, loc, mat, rot=(0, 0, 0), bevel=0.02, segments=1):
    if BEVEL_POLICY == 'city' and max(sx, sy, sz) < 0.75:
        bevel = 0.0
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.scale = (sx, sy, sz)
    return _finish(obj, mat, 'none', bevel, segments)


def bar(sx, sy, sz, loc, mat, rot=(0, 0, 0)):
    """Thin strip / plate without bevel."""
    return box(sx, sy, sz, loc, mat, rot, 0.0)


def cyl(radius, depth, loc, mat, axis='Z', verts=14, bevel=0.0, rot_extra=None):
    if BEVEL_POLICY == 'city':
        verts = min(verts, 12)
        if depth < 0.5:
            bevel = 0.0
    rot = {'Z': (0, 0, 0), 'X': (0, math.pi / 2, 0), 'Y': (math.pi / 2, 0, 0)}[axis]
    if rot_extra is not None:
        rot = rot_extra
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot)
    return _finish(bpy.context.active_object, mat, 'sides', bevel)


def torus(major, minor, loc, mat, axis='Z', major_seg=24, minor_seg=8):
    if BEVEL_POLICY == 'city':
        major_seg = max(8, int(major_seg * 0.72))
        minor_seg = max(4, minor_seg - 1)
    rot = {'Z': (0, 0, 0), 'X': (0, math.pi / 2, 0), 'Y': (math.pi / 2, 0, 0)}[axis]
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor,
                                     major_segments=major_seg, minor_segments=minor_seg,
                                     location=loc, rotation=rot)
    return _finish(bpy.context.active_object, mat, 'all')


def sphere(radius, loc, mat, seg=12):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2 if seg > 12 else 1, radius=radius, location=loc)
    return _finish(bpy.context.active_object, mat, 'all')


def cone(r1, r2, depth, loc, mat, verts=14, bevel=0.0):
    bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r1, radius2=r2, depth=depth, location=loc)
    return _finish(bpy.context.active_object, mat, 'sides', bevel)


def tube(p1, p2, radius, mat, verts=10):
    v1, v2 = Vector(p1), Vector(p2)
    d = v2 - v1
    mid = (v1 + v2) / 2
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=d.length, location=mid)
    obj = bpy.context.active_object
    obj.rotation_mode = 'QUATERNION'
    obj.rotation_quaternion = d.to_track_quat('Z', 'Y')
    return _finish(obj, mat, 'sides', 0.0)


def dish(center, direction, radius, depth, mat, verts=18):
    """Open parabolic dish: wide rim pointing along `direction`, single surface, double-sided mat."""
    d = Vector(direction).normalized()
    bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=radius, radius2=radius * 0.14, depth=depth, location=(0, 0, 0))
    obj = bpy.context.active_object
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    caps = [f for f in bm.faces if len(f.verts) == verts]
    if caps:
        wide = max(caps, key=lambda f: sum(v.co.x ** 2 + v.co.y ** 2 for v in f.verts))
        bmesh.ops.delete(bm, geom=[wide], context='FACES')
    bm.to_mesh(obj.data)
    bm.free()
    obj.rotation_mode = 'QUATERNION'
    obj.rotation_quaternion = (-d).to_track_quat('Z', 'Y')
    obj.location = Vector(center) + d * 0.04
    return _finish(obj, mat, 'sides', 0.0)


# ---------------------------------------------------------------- part framework
PARTS = []
META = {
    'Village_Base': dict(
        label='Plaza Foundation', category='structure', zone='plaza', role='base',
        description='Compact plaza pad with tiled deck, inlaid red light strips, perimeter rim, low rear wall, drains and entry bollards. Carries every village part at ground level.',
        specs=[['FOOTPRINT', '13.5 × 8.4 m'], ['RIM WALL', '0.26 m'], ['RED INLAY', '12 RUNS']]),
    'Bunker_Hull': dict(
        label='Bunker Hull', category='structure', zone='bunker', role='shell',
        description='Armored annex and rear-left tower: faceted graphite plate, hazard chevrons, armored slits, vents, recessed service pocket, parapet roof and red beacon strips.',
        specs=[['ANNEX', '3.35 × 2.10 × 2.10 m'], ['TOWER', '2.30 × 2.10 × 4.25 m'], ['HEIGHT', '4.25 m']]),
    'Bunker_RoofHatch': dict(
        label='Roof Hatch', category='system', zone='bunker', role='hatch',
        description='Hinged armored roof hatch over the reactor bay: steel rim, two-plate lid, relief ribs, hinges, lift pistons and a red status strip. Lifts straight up on explode.',
        specs=[['LID', '1.24 × 1.14 m'], ['TRAVEL', '+1.50 m Y'], ['HINGES', '2']],
        hotspot=dict(anchor=[0, 0.3, 0], label='ROOF HATCH', metric='LIFT +1.50 m · ARMORED')),
    'Bunker_TowerCap': dict(
        label='Tower Cap', category='system', zone='bunker', role='tower_cap',
        description='Tower crown: overhanging graphite slabs, four crenel blocks, antenna collar, vent slots and four red corner beacons. Lifts to clear the comms mast.',
        specs=[['CAP', '2.60 × 2.40 m'], ['TRAVEL', '+1.45 m Y'], ['BEACONS', '4 RED']]),
    'Bunker_Core': dict(
        label='Core Reactor', category='system', zone='bunker', role='core',
        description='Reactor core pedestal and column: stepped base, steel column, red glow rod, four cage rods, top emitter cone and hot tip. Rises through the open hatch on explode; rings are separate.',
        specs=[['COLUMN', 'Ø 0.30 m · 1.30 m'], ['CAGE RODS', '4'], ['TRAVEL', '+1.08 m Y']],
        hotspot=dict(anchor=[0, 0.62, 0], label='CORE REACTOR', metric='LIFT +1.08 m · 3 RINGS')),
    'Bunker_CoreRings': dict(
        label='Core Rings', category='system', zone='bunker', role='core_rings',
        description='Three emissive red containment rings with four steel clamps that ride the reactor column. Slide up and forward off the core on explode.',
        specs=[['RINGS', '3'], ['RING Ø', '0.84 / 0.68 / 0.52 m'], ['TRAVEL', '+1.62 m Y · +0.62 m Z']]),
    'Bunker_PowerCell': dict(
        label='Power Cell Bank', category='system', zone='bunker', role='power_cell',
        description='Battery bank skid: cradle plates, steel banding, bus bars feeding the hull, carry handle, front end plate and bus monitor. Slides +X on explode; the two cells lift out separately.',
        specs=[['CELLS', '2 (SEPARATE PARTS)'], ['SKID', '0.74 × 1.16 m'], ['TRAVEL', '+1.15 m X']],
        hotspot=dict(anchor=[0, 0.55, 0], label='POWER CELL', metric='SLIDE +1.15 m · 2 CELLS')),
    'Bunker_PowerCellA': dict(
        label='Power Cell A', category='system', zone='bunker', role='power_cell_a',
        description='Front battery cell: cylindrical steel canister with three steel bands, red status strip, hazard insulator cap and a red charge band. Lifts out forward and east on explode.',
        specs=[['CELL', 'Ø 0.40 × 1.24 m'], ['BANDS', '3 + CHARGE RING'], ['TRAVEL', '+1.38 m X · +0.62 m Z']]),
    'Bunker_PowerCellB': dict(
        label='Power Cell B', category='system', zone='bunker', role='power_cell_b',
        description='Rear battery cell: cylindrical steel canister with three steel bands, red status strip, hazard insulator cap and a red charge band. Lifts out higher and rearward on explode.',
        specs=[['CELL', 'Ø 0.40 × 1.24 m'], ['BANDS', '3 + CHARGE RING'], ['TRAVEL', '+1.38 m X · -0.62 m Z']]),
    'Bunker_CommsArray': dict(
        label='Comms Mast', category='system', zone='bunker', role='comms',
        description='Tower-top comms mast to 6.3 m: base box, collar, steel segments, cross arms with relay drums, sensor wheel, relay box and red beacon. The dish and blade antennas detach as separate parts.',
        specs=[['MAST', '6.3 m TIP'], ['ARMS', '2 CROSS ARMS'], ['TRAVEL', '+0.95 m Y']],
        hotspot=dict(anchor=[0, 0.45, 0], label='COMMS ARRAY', metric='MAST 6.3 m · DISH 1.2 m')),
    'Bunker_CommsDish': dict(
        label='Comms Dish', category='system', zone='bunker', role='comms_dish',
        description='1.2 m parabolic dish with steel rim, hub, feed horn and three struts, aimed front-left. Swings out left and forward above the mast on explode.',
        specs=[['DISH', 'Ø 1.2 m'], ['FEED', '3-STRUT HORN'], ['TRAVEL', '-0.55 m X · +1.25 m Y']]),
    'Bunker_CommsBlade': dict(
        label='Blade Antennas', category='system', zone='bunker', role='comms_blade',
        description='Side blade antenna pair on the mast shoulder: slanted whip with amber tip, dark blade fin and red marker band. Swings out left and back on explode.',
        specs=[['BLADES', '2'], ['WHIP', '0.95 m'], ['TRAVEL', '-0.50 m X · +1.55 m Y']]),
    'Bunker_Counter': dict(
        label='Service Counter', category='system', zone='bunker', role='counter',
        description='Recessed service counter facing the forecourt: cabinet body, three front panels, steel counter top with red under-lip, keypad terminal and amber intercom post. Slides forward; shutter is separate.',
        specs=[['CABINET', '1.38 m W'], ['TOP', '1.44 × 0.48 m'], ['TRAVEL', '+1.10 m Z']]),
    'Bunker_Shutter': dict(
        label='Roll Shutter', category='system', zone='bunker', role='shutter',
        description='Roll shutter assembly: housing with red strip, eight ribbed steel slats, side rails and top lintel housing. Slides further forward and up out of the counter pocket on explode.',
        specs=[['SHUTTER', '1.30 × 0.82 m'], ['SLATS', '8'], ['TRAVEL', '+1.72 m Z']]),
    'Bunker_Canopy': dict(
        label='Armored Canopy', category='structure', zone='bunker', role='canopy',
        description='Projecting armored canopy: graphite slab, sloped top armor plate, four fascia beams, hazard chevrons, underside ribs and a cool work-light bar. Lifts up and out; frame and wings are separate.',
        specs=[['SPAN', '3.90 × 1.80 m'], ['FASCIA', '4 BEAMS'], ['TRAVEL', '+0.95 m Y']]),
    'Bunker_CanopyFrame': dict(
        label='Canopy Frame', category='structure', zone='bunker', role='canopy_frame',
        description='Two front canopy posts with base plates, steel caps, diagonal and side braces, tie rods back to the roof and rear straps. Slides forward and lifts slightly on explode.',
        specs=[['POSTS', '2 × 2.26 m'], ['BRACES', '4'], ['TRAVEL', '+0.74 m Y']]),
    'Bunker_CanopyWings': dict(
        label='Canopy Wing Panels', category='structure', zone='bunker', role='canopy_wings',
        description='Two side armor wings extending the canopy: graphite plates with sloped skins, dark front beams, hazard chevrons, red edge strips, hinge brackets and support struts.',
        specs=[['WINGS', '2 × 0.62 × 1.72 m'], ['STRUTS', '2'], ['TRAVEL', '+1.80 m Y']]),
    'Bunker_VentStack': dict(
        label='Exhaust Stack', category='system', zone='bunker', role='vent_stack',
        description='Exhaust stack on the west flank: ducted base, ribbed flue, red glow band, bypass pipe, thin vent pipe and rear duct into the tower. Lifts left and up; the cap is a separate part.',
        specs=[['FLUE BODY', '2.08 m TOP'], ['FLUE', 'Ø 0.54 m'], ['TRAVEL', '-0.85 m X']]),
    'Bunker_VentCap': dict(
        label='Exhaust Cap', category='system', zone='bunker', role='vent_cap',
        description='Vent stack cap: ember ring, conical cowl, steel hat, three stay struts and a red beacon band. Lifts higher than the stack on explode.',
        specs=[['COWL', 'Ø 0.72 m'], ['STAYS', '3'], ['TRAVEL', '-0.85 m X · +0.92 m Y']]),
    'Bunker_CableRig': dict(
        label='Cable Harness', category='system', zone='bunker', role='cable_rig',
        description='Tower junction plate with four sockets, four main conduits to the roof terminal, mid clamp bar and two vertical drops on the tower east face. Lifts up and out.',
        specs=[['RUNS', '4 + 2 DROPS'], ['CONDUIT', 'Ø 0.09–0.11 m'], ['TRAVEL', '+0.70 m Y']]),
    'Bunker_CableTray': dict(
        label='Cable Tray', category='system', zone='bunker', role='cable_tray',
        description='Roof cable tray and terminal box: four sockets, red status strip, ladder rails with four rungs, four runs over the parapet to the canopy and a clamp bar.',
        specs=[['RUNS', '4 OVER PARAPET'], ['TRAY', '2 RAILS · 4 RUNGS'], ['TRAVEL', '+1.62 m Y']]),
    'Village_Kiosk': dict(
        label='Parts Kiosk', category='village', zone='west', role='kiosk',
        description='West parts kiosk: shuttered serving window, projecting counter shelf, roof vent unit, vertical red sign, side pipes, crate stack and roof beacon. Awning is a separate part.',
        specs=[['SIGN', '1.42 m VERTICAL RED'], ['SHUTTER', '0.86 m W'], ['HEIGHT', '2.54 m']]),
    'Village_KioskAwning': dict(
        label='Kiosk Awning', category='village', zone='west', role='kiosk_awning',
        description='Sloped dark awning over the kiosk serving window with red front edge strip and two steel support arms. Pushes out west, forward and up on explode.',
        specs=[['AWNING', '1.16 × 0.50 m'], ['TILT', '14°'], ['TRAVEL', '-0.72 m X · +0.46 m Y']]),
    'Village_Arcade': dict(
        label='Arcade Block', category='village', zone='east', role='arcade',
        description='East arcade block: recessed storefront with three red light bars, sloped awning, roof AC unit, vented side walls, rear service door and a service step. The roof sign is separate.',
        specs=[['FRONTAGE', '2.20 m'], ['LIGHT BARS', '3 RED'], ['HEIGHT', '2.90 m']]),
    'Village_ArcadeSign': dict(
        label='Arcade Roof Sign', category='village', zone='east', role='arcade_sign',
        description='Roof sign housing with three red light bars, top rail, steel side blocks and two support legs. Lifts up and out east on explode.',
        specs=[['SIGN', '1.74 × 0.52 m'], ['BARS', '3 RED'], ['TRAVEL', '+1.20 m X · +0.72 m Y']]),
    'Village_WatchTower': dict(
        label='Signal Watchtower', category='village', zone='east', role='watchtower',
        description='Rear-east lattice watchtower: four tapering legs, three braced bays, railed platform, equipment cabin, ladder and red relay beacon at 4.4 m.',
        specs=[['MAST', '4.4 m'], ['LATTICE', '4 LEGS · 3 BAYS'], ['BEACON', 'RED']]),
    'Village_GateArch': dict(
        label='Plaza Gate', category='village', zone='plaza', role='gate_arch',
        description='Plaza entry gate pillars: two hazard-striped posts with steel trims, side armor fins, rear support struts, threshold plate and a teal access panel. Lintel and leaves are separate.',
        specs=[['PORTAL', '3.10 m'], ['PILLARS', '2 × 2.85 m'], ['TRAVEL', '+0.35 m Y']],
        hotspot=dict(anchor=[0, 1.85, 0], label='PLAZA GATE', metric='PORTAL 3.1 m · RED SIGNAL')),
    'Village_GateLintel': dict(
        label='Gate Lintel', category='village', zone='plaza', role='gate_lintel',
        description='Armored gate lintel: graphite beam, dark armor plate, red signal strip, amber end caps, top plate, three red beacons, hanging signal unit and a sensor pod.',
        specs=[['LINTEL', '4.10 m'], ['BEACONS', '3 RED'], ['TRAVEL', '+1.02 m Y']]),
    'Village_GateLeaves': dict(
        label='Gate Leaves', category='village', zone='plaza', role='gate_leaves',
        description='Two steel gate leaves hinged inside the pillars and swung open into the plaza: graphite panels, armor bands, hazard chevrons, red signal strips, hinge barrels and rollers.',
        specs=[['LEAVES', '2 × 0.92 × 2.05 m'], ['HINGES', '4 BARRELS'], ['TRAVEL', '+1.78 m Y']]),
    'Village_Props': dict(
        label='Utility Clutter', category='village', zone='plaza', role='props',
        description='Low utility clutter: crate stack with survey drone, two drums, cable spool, two barriers, tool crate and a caged generator with exhaust.',
        specs=[['PIECES', '12'], ['CRATES', '2 + DRONE'], ['DRUMS', '2']]),
}


def make_part(name, pivot_bl, explode_offset, objs):
    meta = META[name]
    objs = [o for o in objs if o is not None]
    if not objs:
        raise RuntimeError('no geometry for ' + name)
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = name
    obj.data.name = name + '_mesh'
    bpy.context.scene.cursor.location = pivot_bl
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.origin_set(type='ORIGIN_CURSOR')
    obj['part_category'] = meta['category']
    obj['part_role'] = meta['role']
    obj['part_zone'] = meta['zone']
    obj['explode_offset_three'] = json.dumps(explode_offset)
    px, py, pz = pivot_bl
    original = [round(px, 4), round(pz, 4), round(-py, 4)]
    exploded = [round(original[i] + explode_offset[i], 4) for i in range(3)]
    desc = meta['description']
    if len(desc) > 200:
        raise RuntimeError('%s description too long (%d)' % (name, len(desc)))
    rec = {
        'name': name, 'label': meta['label'], 'category': meta['category'], 'zone': meta['zone'], 'sector': meta['sector'], 'role': meta['role'],
        'description': desc, 'specs': meta['specs'], 'operator': None,
        'original': original, 'explodeOffset': list(explode_offset), 'exploded': exploded,
        'pivot_blender': [round(px, 4), round(py, 4), round(pz, 4)],
        'objectBlender': {'location': [round(v, 4) for v in obj.location]},
    }
    if 'hotspot' in meta:
        rec['hotspot'] = meta['hotspot']
    PARTS.append(rec)
    tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    print('part %-22s loc %s tris %6d mats %d' % (name, [round(v, 3) for v in obj.location], tris, len(obj.data.materials)))
    return obj


# ================================================================ 1. Village_Base
def build_base():
    o = []
    # ---- V2 plaza plinth (geometry unchanged; sits 5 mm proud of the V3 base slab)
    o.append(box(12.7, 7.6, 0.12, (0, -0.40, -0.22), M['dark'], bevel=0.04))
    o.append(box(13.5, 8.4, 0.20, (0, -0.40, -0.10), M['pad'], bevel=0.05, segments=2))
    # tiled deck plates (top z = 0.012) in a 5 x 4 grid with strip gaps
    xs = [-5.0, -2.5, 0.0, 2.5, 5.0]
    ys = [-3.5, -1.65, 0.2, 2.05]
    for ix, x in enumerate(xs):
        for iy, y in enumerate(ys):
            mat = M['basalt'] if (ix + iy) % 2 == 0 else M['tile']
            if (ix, iy) in ((2, 1), (2, 2)):
                mat = M['basalt']
            o.append(box(2.38, 1.73, 0.012, (x, y, 0.006), mat, bevel=0.012, segments=1))
    # inlaid red light strips in the gaps (top z = 0.022)
    z = 0.011
    red = M['em_red']

    def strip(x0, x1, y0, y1):
        o.append(bar(abs(x1 - x0), abs(y1 - y0), 0.022, ((x0 + x1) / 2, (y0 + y1) / 2, z), red))

    strip(-3.69, -1.31, -2.605, -2.535)   # gap line y=-2.57 middle-left
    strip(1.31, 3.69, -2.605, -2.535)     # middle-right
    strip(-6.10, -3.81, -0.755, -0.685)   # kiosk approach
    strip(3.81, 6.10, -0.755, -0.685)     # arcade side
    strip(-1.285, -1.215, -4.37, -2.605)  # vertical x=-1.25 front
    strip(1.215, 1.285, -4.37, -2.605)
    strip(-1.285, -1.215, -0.685, 1.10)   # vertical x=-1.25 inner
    strip(1.215, 1.285, -0.685, 1.10)
    strip(-3.785, -3.715, -3.45, -2.605)  # vertical x=-3.75
    strip(3.715, 3.785, -3.45, -2.605)
    strip(3.715, 3.785, -0.685, 0.95)
    strip(-0.35, 1.25, -3.66, -3.60)      # gateway threshold line
    # perimeter rim walls (0.26 wide, 0.16 tall) with gaps
    rim = M['rim']
    for x in (-6.62, 6.62):
        for y0, y1 in ((-4.45, -1.85), (-1.65, 0.95), (1.15, 3.62)):
            o.append(box(0.26, y1 - y0, 0.16, (x, (y0 + y1) / 2, 0.08), rim, bevel=0.03))
    for x0, x1 in ((-6.48, -2.55), (-2.35, 1.75), (1.95, 6.48)):
        o.append(box(x1 - x0, 0.26, 0.16, ((x0 + x1) / 2, 3.62, 0.08), rim, bevel=0.03))
    # front curbs flanking the gate opening
    o.append(box(4.70, 0.26, 0.14, (-3.92, -4.47, 0.07), rim, bevel=0.03))
    o.append(box(3.80, 0.26, 0.14, (4.50, -4.47, 0.07), rim, bevel=0.03))
    # corner bollards with red caps
    for x, y in ((-6.60, -4.45), (-6.60, 3.62), (6.60, -4.45), (6.60, 3.62)):
        o.append(box(0.34, 0.34, 0.24, (x, y, 0.12), M['steeldark'], bevel=0.03))
        o.append(bar(0.20, 0.20, 0.035, (x, y, 0.26), M['em_red']))
    # low rear rim walls
    o.append(box(3.9, 0.14, 0.34, (-2.05, 3.66, 0.17), M['graphite'], bevel=0.03))
    o.append(box(3.9, 0.18, 0.035, (-2.05, 3.66, 0.36), M['steel'], bevel=0.01))
    o.append(bar(2.6, 0.03, 0.03, (-2.05, 3.565, 0.25), M['em_red']))
    o.append(box(3.5, 0.14, 0.34, (3.05, 3.66, 0.17), M['graphite'], bevel=0.03))
    o.append(box(3.5, 0.18, 0.035, (3.05, 3.66, 0.36), M['steel'], bevel=0.01))
    o.append(bar(2.2, 0.03, 0.03, (3.05, 3.565, 0.25), M['em_red']))
    # drains
    for dx, dy, r in ((3.0, -3.08, 0.0), (-4.55, -3.52, 0.0), (2.95, 2.98, 0.0)):
        o.append(box(0.66, 0.34, 0.018, (dx, dy, 0.021), M['dark'], rot=(0, 0, r)))
        for i in range(4):
            o.append(bar(0.52, 0.032, 0.02, (dx, dy - 0.105 + i * 0.07, 0.03), M['steeldark']))
    # entry bollards at the gate approach
    for bx, by in ((-1.95, -4.02), (2.85, -4.02), (-2.05, -3.30), (2.95, -3.30)):
        o.append(cyl(0.075, 0.55, (bx, by, 0.285), M['steeldark'], 'Z', 12, 0.015))
        o.append(cyl(0.082, 0.05, (bx, by, 0.46), M['hazard'], 'Z', 12))
        o.append(bar(0.05, 0.05, 0.02, (bx, by, 0.57), M['em_amber']))
    # hazard chevrons on the gate threshold
    for i, cx in enumerate((0.05, 0.45, 0.85)):
        o.append(bar(0.30, 0.10, 0.016, (cx, -4.18, 0.018 + 0.004), M['hazard'], rot=(0, 0, rad(-30 if i % 2 == 0 else 30))))
    # emblem plate in front of the gate
    o.append(box(0.9, 0.5, 0.03, (0.45, -4.30, 0.025), M['steeldark'], bevel=0.02))
    o.append(bar(0.62, 0.05, 0.02, (0.45, -4.30, 0.045), M['em_red']))

    # ============================================================ V3 CITY GRID EXPANSION
    # 26 x 17 m slab (Three x -13..13, z -8.5..8.5); top z = -0.005, old pad top stays at 0.0
    o.append(box(26.0, 17.0, 0.20, (0.0, 0.0, -0.105), M['pad'], bevel=0.06, segments=2))

    def slab(x0, x1, y0, y1, top, h, mat):
        o.append(box(x1 - x0, y1 - y0, h, ((x0 + x1) / 2, (y0 + y1) / 2, top - h / 2), mat, bevel=0.0))

    def mk(x0, x1, y0, y1, mat, top=0.006, h=0.008):
        o.append(box(x1 - x0, y1 - y0, h, ((x0 + x1) / 2, (y0 + y1) / 2, top - h / 2), mat, bevel=0.0))

    # district pads (basalt, flush at z = 0.0, clipped where the old plaza plinth already exists)
    slab(-11.90, -6.78, 0.70, 4.60, 0.0, 0.04, M['basalt'])     # power
    slab(6.80, 11.60, 1.40, 5.70, 0.0, 0.04, M['basalt'])       # comms
    slab(-12.20, -6.78, -6.50, -1.70, 0.0, 0.04, M['basalt'])   # fab
    slab(6.80, 11.60, -6.20, -1.70, 0.0, 0.04, M['basalt'])     # gate
    # south plaza tiles in front of the gate line (kept out of the crew apron y -5.0..-3.6)
    slab(-6.0, 6.0, -6.50, -5.30, 0.0, 0.04, M['tile'])
    slab(-11.5, -7.0, 4.95, 5.75, 0.0, 0.04, M['tile'])         # power sidewalk
    slab(7.0, 11.2, 6.0, 6.42, 0.0, 0.04, M['tile'])            # comms sidewalk
    slab(-12.0, -7.0, -6.85, -6.55, 0.0, 0.04, M['tile'])       # fab curb strip
    slab(7.0, 11.2, -6.48, -6.22, 0.0, 0.04, M['tile'])         # gate curb strip

    # roads (dark, top z = -0.002; buried cleanly where they pass under the old plaza plinth)
    slab(-12.30, 12.30, 6.45, 7.95, -0.002, 0.03, M['dark'])    # north avenue
    slab(-12.30, 12.30, -7.95, -6.55, -0.002, 0.03, M['dark'])  # south avenue
    slab(-12.30, -6.78, -1.85, 0.75, -0.002, 0.03, M['dark'])   # west main street
    slab(6.78, 12.30, -1.85, 1.45, -0.002, 0.03, M['dark'])     # east main street
    slab(-6.55, -5.35, -6.55, 6.45, -0.002, 0.03, M['dark'])    # west cross street
    slab(5.55, 6.55, -6.55, 6.45, -0.002, 0.03, M['dark'])      # east cross street
    slab(-0.75, 0.75, 3.80, 6.45, -0.002, 0.03, M['dark'])      # north spine

    # road edge lines
    for yy in (6.52, 7.88):
        o.append(bar(24.2, 0.05, 0.012, (0.0, yy, 0.0), M['steeldark']))
    for yy in (-6.62, -7.88):
        o.append(bar(24.2, 0.05, 0.012, (0.0, yy, 0.0), M['steeldark']))
    for yy in (-1.78, 0.68):
        o.append(bar(5.3, 0.05, 0.012, (-9.45, yy, 0.0), M['steeldark']))
    for yy in (-1.78, 1.38):
        o.append(bar(5.3, 0.05, 0.012, (9.45, yy, 0.0), M['steeldark']))
    for xx in (-6.48, -5.42):
        for y0, y1 in ((-6.45, -4.75), (3.85, 6.40)):
            o.append(bar(0.05, y1 - y0, 0.012, (xx, (y0 + y1) / 2, 0.0), M['steeldark']))
    for xx in (5.62, 6.48):
        for y0, y1 in ((-6.45, -4.75), (3.85, 6.40)):
            o.append(bar(0.05, y1 - y0, 0.012, (xx, (y0 + y1) / 2, 0.0), M['steeldark']))
    # centre dashes
    for i in range(15):
        cx = -11.2 + i * 1.6
        if -1.1 < cx < 1.1:
            continue
        mk(cx - 0.30, cx + 0.30, 7.165, 7.235, M['em_amber'])
    for i in range(13):
        cx = -10.8 + i * 1.8
        if -0.2 < cx < 1.3:
            continue
        mk(cx - 0.30, cx + 0.30, -7.285, -7.215, M['em_red'])
    for i in range(4):
        cy = -1.45 + i * 0.68
        mk(-9.90 - 0.26, -9.90 + 0.26, cy - 0.04, cy + 0.04, M['em_amber'])
    for i in range(4):
        cy = -1.45 + i * 0.68
        mk(10.0 - 0.26, 10.0 + 0.26, cy - 0.04, cy + 0.04, M['em_amber'])
    for y0, y1 in ((-6.30, -4.80), (3.90, 6.30)):
        for i in range(5):
            cy = y0 + (i + 0.5) * (y1 - y0) / 5
            mk(-6.00, -5.90, cy - 0.05, cy + 0.05, M['em_teal'])
            mk(5.90, 6.00, cy - 0.05, cy + 0.05, M['em_teal'])

    # crosswalks (hazard bars)
    for cx in (-0.56, -0.28, 0.0, 0.28, 0.56):
        mk(cx - 0.09, cx + 0.09, 6.62, 7.78, M['hazard'], top=0.006)
    for cx in (0.14, 0.42, 0.70, 0.98):
        mk(cx - 0.09, cx + 0.09, -7.80, -6.70, M['hazard'], top=0.006)
    for cx in (-9.22, -8.94, -8.66, -8.38):
        mk(cx - 0.08, cx + 0.08, -1.66, 0.56, M['hazard'], top=0.006)
    for cx in (8.36, 8.64, 8.92, 9.20):
        mk(cx - 0.08, cx + 0.08, -1.66, 1.26, M['hazard'], top=0.006)
    for cy in (4.86, 5.12, 5.38, -6.22, -5.96, -5.70):
        mk(-6.40, -5.50, cy - 0.07, cy + 0.07, M['hazard'], top=0.006)
        mk(5.70, 6.40, cy - 0.07, cy + 0.07, M['hazard'], top=0.006)

    # red inlay accent lines along the outer edge of each district pad + teal corner markers
    mk(-11.55, -7.05, 4.50, 4.56, M['em_red'])
    mk(7.05, 11.40, 5.60, 5.66, M['em_red'])
    mk(-11.90, -7.05, -6.46, -6.40, M['em_red'])
    mk(7.05, 11.40, -6.16, -6.10, M['em_red'])
    for (tx, ty) in ((-11.70, 4.34), (-6.96, 0.88), (6.98, 5.46), (11.40, 1.58),
                     (-12.0, -6.34), (-6.96, -1.88), (6.98, -6.02), (11.40, -1.88)):
        mk(tx - 0.12, tx + 0.12, ty - 0.12, ty + 0.12, M['em_teal'], top=0.007, h=0.010)

    # outer perimeter rim (0.16 tall) with openings at the avenues / spine / crosswalk
    for x0, x1 in ((-12.60, -0.78), (0.78, 12.60)):
        o.append(box(x1 - x0, 0.26, 0.16, ((x0 + x1) / 2, 8.36, 0.075), rim, bevel=0.03))
    for x0, x1 in ((-12.60, -1.15), (1.15, 12.60)):
        o.append(box(x1 - x0, 0.26, 0.16, ((x0 + x1) / 2, -8.36, 0.075), rim, bevel=0.03))
    for y0, y1 in ((-8.23, -1.85), (0.75, 8.23)):
        o.append(box(0.26, y1 - y0, 0.16, (-12.86, (y0 + y1) / 2, 0.075), rim, bevel=0.03))
    for y0, y1 in ((-8.23, -1.85), (1.45, 8.23)):
        o.append(box(0.26, y1 - y0, 0.16, (12.86, (y0 + y1) / 2, 0.075), rim, bevel=0.03))
    # outer corner bollards
    for x, y in ((-12.52, -8.04), (-12.52, 8.04), (12.52, -8.04), (12.52, 8.04)):
        o.append(box(0.36, 0.36, 0.26, (x, y, 0.125), M['steeldark'], bevel=0.03))
        o.append(bar(0.22, 0.22, 0.035, (x, y, 0.27), M['em_red']))
    # gate posts at the avenue mouths
    for x, y in ((-12.42, -1.98), (-12.42, 0.88), (12.42, -1.98), (12.42, 1.58)):
        o.append(box(0.30, 0.30, 0.62, (x, y, 0.31), M['steeldark'], bevel=0.03))
        o.append(bar(0.32, 0.32, 0.08, (x, y, 0.44), M['hazard']))
        o.append(sphere(0.06, (x, y, 0.66), M['em_redhot'], 6))
    # drains on the new roads
    for dx, dy in ((-9.4, 6.82), (-3.3, 6.82), (4.1, 6.82), (9.4, 6.82), (-8.2, -6.94), (8.2, -6.94), (-11.7, -1.55), (11.7, 1.15)):
        o.append(box(0.62, 0.32, 0.02, (dx, dy, 0.004), M['dark'], bevel=0.0))
        for i in range(3):
            o.append(bar(0.50, 0.032, 0.018, (dx, dy - 0.08 + i * 0.08, 0.016), M['steeldark']))
    # district pad corner bollards (short, amber cap)
    for bx, by in ((-11.80, 4.48), (-6.88, 4.48), (6.90, 5.58), (11.48, 5.58),
                   (-12.08, -6.40), (-6.88, -6.40), (6.90, -6.10), (11.48, -6.10)):
        o.append(cyl(0.07, 0.50, (bx, by, 0.25), M['steeldark'], 'Z', 10, 0.015))
        o.append(cyl(0.078, 0.05, (bx, by, 0.38), M['hazard'], 'Z', 10))
        o.append(bar(0.05, 0.05, 0.02, (bx, by, 0.51), M['em_amber']))
    return o


# ================================================================ 2. Bunker_Hull
def build_hull():
    o = []
    # ---- annex main body (x -1.40..1.95, y -0.55..1.55, z 0..2.10)
    o.append(box(3.55, 2.30, 0.18, (0.275, 0.50, 0.09), M['dark'], bevel=0.035))
    o.append(box(3.35, 2.10, 2.10, (0.275, 0.50, 1.05), M['graphite'], bevel=0.05, segments=2))
    # front wings framing the recessed service pocket (pocket x 0.05..1.55, y -0.90..-0.55)
    o.append(box(1.45, 0.35, 2.10, (-0.675, -0.725, 1.05), M['graphite'], bevel=0.04, segments=2))
    o.append(box(0.40, 0.35, 2.10, (1.75, -0.725, 1.05), M['graphite'], bevel=0.04, segments=2))
    o.append(box(1.56, 0.40, 0.14, (-0.675, -0.725, 0.07), M['dark'], bevel=0.025))
    o.append(box(0.50, 0.40, 0.14, (1.75, -0.725, 0.07), M['dark'], bevel=0.025))
    # pocket lintel over the counter / shutter
    o.append(box(1.50, 0.36, 0.13, (0.80, -0.725, 2.035), M['dark'], bevel=0.02))
    # roof slab + parapet
    o.append(box(3.50, 2.22, 0.10, (0.275, 0.50, 2.06), M['dark'], bevel=0.035))
    z_roof = 2.11
    o.append(box(3.30, 0.08, 0.13, (0.275, -0.53, z_roof + 0.065), M['graphite'], bevel=0.02))
    o.append(box(3.30, 0.08, 0.13, (0.275, 1.53, z_roof + 0.065), M['graphite'], bevel=0.02))
    o.append(box(0.08, 1.98, 0.13, (-1.37, 0.50, z_roof + 0.065), M['graphite'], bevel=0.02))
    o.append(box(0.08, 1.98, 0.13, (1.92, 0.50, z_roof + 0.065), M['graphite'], bevel=0.02))
    # roof vents on the free strips (clear of the hatch rim x -0.20..1.30, y 0.05..1.15)
    for vx, vy in ((-0.85, 0.95), (1.62, 0.25)):
        o.append(box(0.50, 0.40, 0.14, (vx, vy, z_roof + 0.07), M['dark'], bevel=0.03))
        for i in range(4):
            o.append(bar(0.42, 0.035, 0.05, (vx, vy - 0.135 + i * 0.09, z_roof + 0.145), M['steel']))
    # roof junction box pad for the cable rig (on the west strip)
    o.append(box(0.52, 0.60, 0.05, (-0.55, 0.55, z_roof + 0.025), M['steeldark'], bevel=0.02))
    # ---- front facade: wing bands, slits, chevrons
    wing_y = -0.90
    o.append(box(1.45, 0.07, 0.26, (-0.675, wing_y - 0.02, 0.20), M['dark'], bevel=0.025))          # kick band
    o.append(box(1.47, 0.06, 0.10, (-0.675, wing_y - 0.015, 1.86), M['steeldark'], bevel=0.02))      # upper band
    o.append(box(1.47, 0.06, 0.08, (-0.675, wing_y - 0.015, 2.02), M['steel'], bevel=0.02))
    # armored glow slit on the left wing
    o.append(box(0.46, 0.07, 0.16, (-1.04, wing_y - 0.02, 1.42), M['dark'], bevel=0.025))
    o.append(bar(0.36, 0.025, 0.07, (-1.04, wing_y - 0.06, 1.42), M['em_red']))
    o.append(bar(0.10, 0.025, 0.07, (-0.76, wing_y - 0.06, 1.42), M['em_red']))
    # vent grille on the left wing
    o.append(box(0.46, 0.06, 0.40, (-0.50, wing_y - 0.015, 1.40), M['dark'], bevel=0.02))
    for i in range(5):
        o.append(bar(0.38, 0.035, 0.04, (-0.50, wing_y - 0.04, 1.24 + i * 0.08), M['steel']))
    # hazard chevrons along the wing base band
    for i in range(4):
        cx = -1.18 + i * 0.30
        o.append(bar(0.17, 0.03, 0.11, (cx, wing_y - 0.065, 0.20), M['hazard'], rot=(0, rad(38), 0)))
    # right wing strip + slit
    o.append(bar(0.05, 0.03, 1.72, (1.75, -0.915, 1.20), M['steeldark']))
    o.append(box(0.24, 0.06, 0.16, (1.75, -0.92, 1.55), M['dark'], bevel=0.02))
    o.append(bar(0.16, 0.025, 0.06, (1.75, -0.955, 1.55), M['em_red']))
    # corner pilasters
    for px, py in ((-1.37, -0.86), (0.02, -0.86), (1.57, -0.86), (1.92, -0.86), (-1.37, 1.52), (1.92, 1.52)):
        o.append(box(0.10, 0.10, 2.08, (px, py, 1.04), M['steeldark'], bevel=0.02))
    # ---- west wall (x=-1.40) facing the vent stack
    o.append(box(0.06, 0.86, 0.62, (-1.42, 0.52, 1.25), M['dark'], bevel=0.02))
    for i in range(5):
        o.append(bar(0.035, 0.76, 0.045, (-1.445, 0.52, 1.03 + i * 0.11), M['steel']))
    o.append(box(0.06, 0.60, 0.16, (-1.42, 1.00, 1.90), M['dark'], bevel=0.02))
    o.append(bar(0.025, 0.48, 0.06, (-1.455, 1.00, 1.90), M['em_red']))
    # ---- east wall (x=1.95) facing the power cell bank
    o.append(box(0.06, 0.60, 0.18, (1.97, -0.22, 1.55), M['dark'], bevel=0.02))
    o.append(bar(0.025, 0.46, 0.07, (2.005, -0.22, 1.55), M['em_red']))
    o.append(box(0.06, 0.52, 0.42, (1.97, 1.32, 1.35), M['dark'], bevel=0.02))
    for i in range(4):
        o.append(bar(0.035, 0.44, 0.05, (1.995, 1.32, 1.20 + i * 0.10), M['steel']))
    # ---- rear wall (y=1.55) service details
    o.append(box(0.92, 0.07, 0.72, (-0.60, 1.575, 1.25), M['dark'], bevel=0.025))
    for i in range(6):
        o.append(bar(0.80, 0.035, 0.05, (-0.60, 1.605, 0.98 + i * 0.11), M['steel']))
    o.append(tube((0.85, 1.58, 0.18), (0.85, 1.58, 2.02), 0.05, M['steeldark']))
    o.append(tube((0.85, 1.58, 2.02), (0.25, 1.58, 2.02), 0.05, M['steeldark']))
    o.append(box(0.34, 0.10, 0.40, (1.35, 1.58, 1.20), M['steeldark'], bevel=0.025))
    o.append(bar(0.20, 0.02, 0.04, (1.35, 1.635, 1.30), M['em_amber']))
    # ---- tower (x -3.70..-1.40, y 0.30..2.40, z 0..4.25)
    o.append(box(2.46, 2.26, 0.20, (-2.55, 1.35, 0.10), M['dark'], bevel=0.035))
    o.append(box(2.30, 2.10, 4.25, (-2.55, 1.35, 2.125), M['graphite'], bevel=0.05, segments=2))
    # tower corner ribs + armor bands
    for cx, cy in ((-3.68, 0.32), (-1.42, 0.32), (-3.68, 2.38), (-1.42, 2.38)):
        o.append(box(0.12, 0.12, 4.20, (cx, cy, 2.12), M['steeldark'], bevel=0.025))
    for zz in (1.15, 2.55, 3.90):
        o.append(box(2.36, 2.16, 0.10, (-2.55, 1.35, zz), M['dark'], bevel=0.02))
    # tower front face (y=0.30): louver panel, slit, vertical red guide strip
    o.append(box(1.00, 0.08, 0.92, (-2.12, 0.27, 1.02), M['dark'], bevel=0.03))
    for i in range(6):
        o.append(bar(0.88, 0.04, 0.055, (-2.12, 0.225, 0.68 + i * 0.135), M['steel']))
    o.append(box(0.72, 0.07, 0.18, (-2.95, 0.275, 1.72), M['dark'], bevel=0.025))
    o.append(bar(0.58, 0.025, 0.07, (-2.95, 0.232, 1.72), M['em_red']))
    o.append(box(0.72, 0.07, 0.18, (-2.12, 0.275, 1.72), M['dark'], bevel=0.025))
    o.append(bar(0.58, 0.025, 0.07, (-2.12, 0.232, 1.72), M['em_red']))
    o.append(box(0.62, 0.09, 1.72, (-3.05, 0.285, 2.75), M['steeldark'], bevel=0.03))
    o.append(bar(1.90, 0.04, 0.07, (-2.55, 0.265, 3.78), M['em_red']))
    o.append(box(1.90, 0.06, 0.12, (-2.55, 0.278, 3.95), M['dark'], bevel=0.02))
    # tower east face (x=-1.40) facing annex roof: slits + vents
    for zz in (2.25, 3.25):
        o.append(box(0.08, 0.56, 0.16, (-1.38, 0.62, zz), M['dark'], bevel=0.02))
        o.append(bar(0.025, 0.44, 0.06, (-1.345, 0.62, zz), M['em_red']))
    o.append(box(0.08, 0.62, 0.52, (-1.38, 1.05, 2.70), M['dark'], bevel=0.02))
    for i in range(4):
        o.append(bar(0.04, 0.52, 0.055, (-1.352, 1.05, 2.53 + i * 0.11), M['steel']))
    # tower west face (x=-3.70): service panels
    o.append(box(0.08, 0.90, 1.10, (-3.72, 1.45, 1.90), M['dark'], bevel=0.03))
    o.append(box(0.08, 0.70, 0.50, (-3.72, 0.85, 3.20), M['steeldark'], bevel=0.03))
    o.append(bar(0.025, 0.56, 0.06, (-3.755, 0.85, 3.20), M['em_amber']))
    # tower rear face (y=2.40): riser pipes + vent
    for px in (-3.15, -3.00):
        o.append(tube((px, 2.43, 0.25), (px, 2.43, 3.95), 0.055, M['steeldark']))
    o.append(box(0.70, 0.08, 0.80, (-2.15, 2.415, 2.90), M['dark'], bevel=0.025))
    for i in range(5):
        o.append(bar(0.58, 0.035, 0.06, (-2.15, 2.455, 2.62 + i * 0.14), M['steel']))
    return o


# ================================================================ 3. Bunker_RoofHatch
def build_roof_hatch():
    o = []
    cx, cy = 0.55, 0.60
    # rim frame on the roof (z 2.11..2.20)
    o.append(box(1.50, 0.14, 0.09, (cx, cy - 0.63, 2.155), M['dark'], bevel=0.02))
    o.append(box(1.50, 0.14, 0.09, (cx, cy + 0.63, 2.155), M['dark'], bevel=0.02))
    o.append(box(0.14, 1.12, 0.09, (cx - 0.68, cy, 2.155), M['dark'], bevel=0.02))
    o.append(box(0.14, 1.12, 0.09, (cx + 0.68, cy, 2.155), M['dark'], bevel=0.02))
    # hazard corner markers + steel corner pads
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(bar(0.16, 0.16, 0.025, (cx + sx * 0.68, cy + sy * 0.63, 2.21), M['hazard']))
            o.append(box(0.08, 0.08, 0.055, (cx + sx * 0.72, cy + sy * 0.67, 2.185), M['steel'], bevel=0.01))
    # two-plate armored lid
    o.append(box(1.24, 1.14, 0.075, (cx, cy, 2.265), M['graphite'], bevel=0.025))
    o.append(box(1.06, 0.96, 0.065, (cx, cy, 2.325), M['dark'], bevel=0.03, segments=2))
    # relief ribs
    for rx in (-0.32, 0.0, 0.32):
        o.append(box(0.10, 0.86, 0.035, (cx + rx, cy, 2.368), M['steeldark'], bevel=0.01))
    # red status strip + lock indicator
    o.append(bar(0.88, 0.05, 0.03, (cx, cy - 0.34, 2.368), M['em_red']))
    o.append(bar(0.16, 0.10, 0.03, (cx, cy + 0.40, 2.372), M['em_red']))
    # hinges at the rear edge
    for hx in (-0.26, 0.26):
        o.append(cyl(0.06, 0.28, (cx + hx, cy + 0.60, 2.285), M['steel'], 'X', 12, 0.012))
        o.append(box(0.11, 0.24, 0.05, (cx + hx, cy + 0.52, 2.315), M['steeldark'], bevel=0.012))
    # lift pistons at the sides
    for sx in (-0.52, 0.52):
        o.append(tube((cx + sx, cy + 0.30, 2.185), (cx + sx, cy + 0.26, 2.33), 0.032, M['steel']))
    # front handle
    o.append(tube((cx - 0.18, cy - 0.44, 2.36), (cx - 0.18, cy - 0.44, 2.41), 0.02, M['steel']))
    o.append(tube((cx + 0.18, cy - 0.44, 2.36), (cx + 0.18, cy - 0.44, 2.41), 0.02, M['steel']))
    o.append(bar(0.44, 0.035, 0.035, (cx, cy - 0.44, 2.415), M['steel']))
    return o


# ================================================================ 4. Bunker_TowerCap
def build_tower_cap():
    o = []
    cx, cy = -2.55, 1.35
    o.append(box(2.60, 2.40, 0.16, (cx, cy, 4.28), M['dark'], bevel=0.04, segments=2))
    o.append(box(2.30, 2.10, 0.18, (cx, cy, 4.45), M['graphite'], bevel=0.04, segments=2))
    o.append(box(1.70, 1.60, 0.16, (cx, cy, 4.62), M['dark'], bevel=0.04, segments=2))
    # crenel blocks on the corners
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(box(0.36, 0.36, 0.30, (cx + sx * 1.12, cy + sy * 1.02, 4.51), M['graphite'], bevel=0.04))
            o.append(sphere(0.055, (cx + sx * 1.12, cy + sy * 1.02, 4.70), M['em_redhot'], 6))
    # red beacon strips on the top deck edges
    o.append(bar(1.72, 0.05, 0.045, (cx, cy - 0.82, 4.64), M['em_red']))
    o.append(bar(1.72, 0.05, 0.045, (cx, cy + 0.82, 4.64), M['em_red']))
    o.append(bar(0.05, 1.62, 0.045, (cx - 0.87, cy, 4.64), M['em_red']))
    o.append(bar(0.05, 1.62, 0.045, (cx + 0.87, cy, 4.64), M['em_red']))
    # vent slots on the overhang faces
    for vx in (-0.45, 0.45):
        o.append(box(0.52, 0.05, 0.10, (cx + vx, cy - 1.21, 4.28), M['steel'], bevel=0.01))
        o.append(box(0.52, 0.05, 0.10, (cx + vx, cy + 1.21, 4.28), M['steel'], bevel=0.01))
    # antenna collar + mast seat
    o.append(cyl(0.28, 0.20, (cx, cy, 4.79), M['steeldark'], 'Z', 16, 0.02))
    o.append(torus(0.28, 0.035, (cx, cy, 4.90), M['steel'], 'Z', 20, 6))
    o.append(cone(0.30, 0.22, 0.12, (cx, cy, 4.735), M['dark'], 16))
    return o


# ================================================================ 5. Bunker_Core (+ Bunker_CoreRings)
def build_core():
    o = []
    cx, cy = 0.55, 0.60
    # stepped pedestal
    o.append(cyl(0.62, 0.16, (cx, cy, 0.08), M['dark'], 'Z', 28, 0.02))
    o.append(torus(0.60, 0.035, (cx, cy, 0.17), M['steel'], 'Z', 28, 6))
    o.append(cyl(0.46, 0.14, (cx, cy, 0.23), M['graphite'], 'Z', 24, 0.02))
    o.append(cyl(0.32, 0.20, (cx, cy, 0.40), M['dark'], 'Z', 20, 0.02))
    # column + glowing inner rod
    o.append(cyl(0.15, 1.30, (cx, cy, 1.10), M['steeldark'], 'Z', 16))
    o.append(cyl(0.075, 1.52, (cx, cy, 1.12), M['em_red'], 'Z', 12))
    # cage rods
    for i in range(4):
        a = i * math.pi / 2
        rx, ry = cx + math.cos(a) * 0.50, cy + math.sin(a) * 0.50
        o.append(tube((rx, ry, 0.50), (rx, ry, 1.80), 0.022, M['steel']))
    # pedestal vent blocks around the base (greeble)
    for i in range(4):
        a = i * math.pi / 2 + math.pi / 4
        px, py = cx + math.cos(a) * 0.54, cy + math.sin(a) * 0.54
        o.append(box(0.16, 0.08, 0.09, (px, py, 0.16), M['steeldark'], rot=(0, 0, a), bevel=0.012))
    # top emitter
    o.append(cone(0.16, 0.055, 0.22, (cx, cy, 1.88), M['steel'], 14))
    o.append(sphere(0.055, (cx, cy, 2.00), M['em_redhot'], 6))
    return o


def build_core_rings():
    o = []
    cx, cy = 0.55, 0.60
    # three red torus rings
    for r, z, tube_r in ((0.42, 0.92, 0.045), (0.34, 1.32, 0.038), (0.26, 1.66, 0.032)):
        o.append(torus(r, tube_r, (cx, cy, z), M['em_red'], 'Z', 32, 8))
    # ring clamps on the outer ring + steel guide lugs on the middle ring
    for i in range(4):
        a = i * math.pi / 2 + math.pi / 4
        px, py = cx + math.cos(a) * 0.42, cy + math.sin(a) * 0.42
        o.append(box(0.09, 0.09, 0.14, (px, py, 0.92), M['steeldark'], rot=(0, 0, a), bevel=0.015))
    for i in range(4):
        a = i * math.pi / 2 + math.pi / 4
        px, py = cx + math.cos(a) * 0.34, cy + math.sin(a) * 0.34
        o.append(box(0.07, 0.07, 0.09, (px, py, 1.32), M['steeldark'], rot=(0, 0, a), bevel=0.012))
    return o


# ================================================================ 6. Bunker_PowerCell (+ cells A/B)
def build_power_cell():
    o = []
    cx = 2.38
    # skid + cradle
    o.append(box(0.74, 1.16, 0.12, (cx, 0.55, 0.06), M['dark'], bevel=0.025))
    for cy in (-0.03, 1.13):
        o.append(box(0.80, 0.08, 1.34, (cx, cy, 0.79), M['graphite'], bevel=0.03, segments=2))
        o.append(box(0.84, 0.10, 0.07, (cx, cy, 1.47), M['steeldark'], bevel=0.02))
    for cy in (0.28, 0.82):
        o.append(box(0.68, 0.10, 0.07, (cx, cy, 0.155), M['steeldark'], bevel=0.02))
    # bus bars + feeds to the hull
    for bx in (cx - 0.16, cx + 0.16):
        o.append(box(0.06, 0.92, 0.04, (bx, 0.55, 1.50), M['steel'], bevel=0.01))
    o.append(tube((cx - 0.16, 0.24, 1.52), (1.92, 0.24, 1.72), 0.03, M['rubber']))
    o.append(tube((cx + 0.16, 0.24, 1.52), (1.92, 0.30, 1.78), 0.03, M['rubber']))
    # carry handle
    o.append(bar(0.06, 0.50, 0.05, (cx, 0.55, 1.60), M['steel']))
    o.append(tube((cx, 0.33, 1.52), (cx, 0.33, 1.60), 0.025, M['steel']))
    o.append(tube((cx, 0.77, 1.52), (cx, 0.77, 1.60), 0.025, M['steel']))
    # front end-plate details (face -y) + brackets to the hull
    for i in range(3):
        o.append(bar(0.52, 0.025, 0.05, (cx, -0.075, 0.34 + i * 0.14), M['steel']))
    o.append(bar(0.24, 0.025, 0.06, (cx, -0.075, 1.20), M['em_red']))
    for by in (0.20, 0.90):
        o.append(box(0.16, 0.10, 0.09, (1.97, by, 0.30), M['steeldark'], bevel=0.015))
    # bus monitor box on the front cradle plate (greeble)
    o.append(box(0.22, 0.06, 0.14, (cx - 0.20, -0.09, 1.30), M['dark'], bevel=0.015))
    o.append(bar(0.14, 0.02, 0.05, (cx - 0.20, -0.125, 1.32), M['em_teal']))
    return o


def _power_cell_canister(cx, cy):
    o = []
    o.append(cyl(0.20, 1.24, (cx, cy, 0.78), M['steeldark'], 'Z', 16, 0.02))
    for zz in (0.36, 0.78, 1.18):
        o.append(torus(0.205, 0.022, (cx, cy, zz), M['steel'], 'Z', 18, 6))
    o.append(torus(0.206, 0.018, (cx, cy, 1.36), M['em_red'], 'Z', 18, 6))         # red charge band
    o.append(bar(0.035, 0.06, 0.80, (cx + 0.212, cy, 0.80), M['em_red']))          # red status strip (east)
    o.append(cyl(0.065, 0.09, (cx, cy, 1.44), M['hazard'], 'Z', 12))               # top insulator
    o.append(bar(0.10, 0.035, 0.035, (cx, cy - 0.205, 1.05), M['steel']))          # front lifting lug
    return o


def build_power_cell_a():
    return _power_cell_canister(2.38, 0.29)


def build_power_cell_b():
    return _power_cell_canister(2.38, 0.81)


# ================================================================ 7. Bunker_CommsArray (+ dish, blade)
def build_comms():
    o = []
    cx, cy = -2.55, 1.35
    # base box + collar
    o.append(box(0.44, 0.44, 0.22, (cx, cy, 4.99), M['dark'], bevel=0.03))
    o.append(box(0.30, 0.30, 0.12, (cx, cy, 5.13), M['steeldark'], bevel=0.02))
    # mast segments
    o.append(cyl(0.13, 0.66, (cx, cy, 5.40), M['steeldark'], 'Z', 12))
    o.append(cyl(0.10, 0.52, (cx, cy, 5.86), M['steel'], 'Z', 12))
    o.append(cyl(0.065, 0.22, (cx, cy, 6.19), M['steel'], 'Z', 10))
    for zz, rr in ((5.10, 0.145), (5.62, 0.115), (6.08, 0.085)):
        o.append(torus(rr, 0.03, (cx, cy, zz), M['steel'], 'Z', 14, 6))
    o.append(sphere(0.06, (cx, cy, 6.32), M['em_redhot'], 6))
    # cross arms
    o.append(box(0.06, 0.86, 0.06, (cx, cy, 5.30), M['steel'], bevel=0.012))
    for ay in (-0.38, 0.38):
        o.append(tube((cx, cy + ay, 5.33), (cx, cy + ay, 5.52), 0.022, M['steel']))
        o.append(sphere(0.03, (cx, cy + ay, 5.54), M['em_red'], 6))
    o.append(box(0.92, 0.055, 0.055, (cx, cy, 5.06), M['steel'], bevel=0.012))
    # relay drums on the arm
    for ay in (0.17, 0.53):
        o.append(cyl(0.07, 0.18, (cx, cy + ay - 0.18, 5.30), M['dark'], 'Z', 10, 0.012))
    # dish mount hub (the dish itself is Bunker_CommsDish)
    o.append(cyl(0.11, 0.16, (cx, cy, 6.02), M['steeldark'], 'Z', 12))
    # nav light ring near the mast tip (greeble)
    o.append(torus(0.10, 0.02, (cx, cy, 6.15), M['em_red'], 'Z', 14, 6))
    # sensor wheel facing front (XZ-plane ring) on the mast
    o.append(torus(0.30, 0.03, (cx, cy - 0.16, 5.72), M['steel'], 'Y', 20, 6))
    o.append(tube((cx, cy - 0.16, 5.44), (cx, cy - 0.16, 6.00), 0.02, M['steeldark']))
    o.append(tube((cx - 0.28, cy - 0.16, 5.72), (cx + 0.28, cy - 0.16, 5.72), 0.016, M['steeldark']))
    # relay box with LED + base junction box (greeble)
    o.append(box(0.26, 0.20, 0.24, (cx + 0.24, cy - 0.10, 5.62), M['dark'], bevel=0.025))
    o.append(bar(0.16, 0.02, 0.04, (cx + 0.24, cy - 0.205, 5.66), M['em_red']))
    o.append(box(0.16, 0.10, 0.14, (cx + 0.10, cy - 0.26, 5.02), M['steeldark'], bevel=0.02))
    o.append(bar(0.08, 0.02, 0.03, (cx + 0.10, cy - 0.315, 5.04), M['em_amber']))
    return o


def build_comms_dish():
    o = []
    cx, cy = -2.55, 1.35
    # dish (faces front-left and slightly up) — 1.2 m diameter
    aim = Vector((-0.62, -0.72, 0.30)).normalized()
    dc = Vector((cx, cy, 6.00))
    o.append(dish(dc, aim, 0.60, 0.24, M['dish'], 18))
    # dish rim torus in the rim plane + feed horn + struts
    rim_c = dc + aim * 0.17
    bpy.ops.mesh.primitive_torus_add(major_radius=0.60, minor_radius=0.026, major_segments=20, minor_segments=6,
                                     location=rim_c)
    rim = bpy.context.active_object
    rim.rotation_mode = 'QUATERNION'
    rim.rotation_quaternion = aim.to_track_quat('Z', 'Y')
    o.append(_finish(rim, M['steel'], 'all'))
    feed_tip = dc + aim * 0.50
    o.append(tube(dc + aim * 0.05, feed_tip, 0.028, M['steel']))
    o.append(sphere(0.05, feed_tip, M['em_red'], 6))
    side_a = aim.cross(Vector((0, 0, 1))).normalized()
    side_b = aim.cross(side_a).normalized()
    for i in range(3):
        a = i * 2 * math.pi / 3 + 0.5
        rim_pt = rim_c + (side_a * math.cos(a) + side_b * math.sin(a)) * 0.58
        o.append(tube(rim_pt, feed_tip, 0.012, M['steel']))
    # rear counterweight pack on the dish back (greeble)
    cw = dc - aim * 0.17
    o.append(box(0.20, 0.16, 0.16, (cw.x, cw.y, cw.z), M['dark'], bevel=0.02))
    o.append(bar(0.10, 0.03, 0.04, (cw.x, cw.y - 0.09, cw.z), M['em_amber']))
    return o


def build_comms_blade():
    o = []
    cx, cy = -2.55, 1.35
    # slanted whip antenna + amber tip
    o.append(tube((cx - 0.24, cy + 0.22, 5.20), (cx - 0.34, cy + 0.34, 6.05), 0.018, M['steel']))
    o.append(sphere(0.032, (cx - 0.345, cy + 0.345, 6.07), M['em_amber'], 6))
    # blade fin + red marker band (new geometry)
    o.append(box(0.035, 0.16, 0.50, (cx - 0.345, cy + 0.345, 6.20), M['steeldark'], rot=(rad(-10), rad(6), 0), bevel=0.01))
    o.append(bar(0.05, 0.035, 0.06, (cx - 0.35, cy + 0.35, 6.06), M['em_red']))
    # short dipole stub with red tip
    o.append(tube((cx - 0.18, cy + 0.20, 5.42), (cx - 0.46, cy + 0.48, 5.72), 0.014, M['steel'], 6))
    o.append(sphere(0.026, (cx - 0.47, cy + 0.49, 5.73), M['em_red'], 6))
    return o


# ================================================================ 8. Bunker_Counter
def build_counter():
    o = []
    # cabinet
    o.append(box(1.42, 0.44, 0.10, (0.78, -0.78, 0.05), M['dark'], bevel=0.02))
    o.append(box(1.38, 0.38, 0.82, (0.78, -0.78, 0.41), M['graphite'], bevel=0.03, segments=2))
    for px in (0.34, 0.78, 1.22):
        o.append(box(0.36, 0.03, 0.46, (px, -0.975, 0.44), M['steeldark'], bevel=0.015))
        o.append(bar(0.14, 0.03, 0.03, (px, -0.995, 0.63), M['steel']))
    # counter top + red under-lip strip
    o.append(box(1.44, 0.48, 0.07, (0.78, -0.78, 0.855), M['steel'], bevel=0.025, segments=2))
    o.append(bar(1.30, 0.03, 0.035, (0.78, -1.005, 0.80), M['em_red']))
    # keypad terminal (teal screen, minor accent)
    o.append(box(0.26, 0.10, 0.22, (1.30, -0.86, 1.03), M['dark'], bevel=0.02))
    o.append(bar(0.20, 0.02, 0.10, (1.30, -0.915, 1.055), M['em_teal']))
    o.append(bar(0.18, 0.02, 0.035, (1.30, -0.915, 0.965), M['steel']))
    # intercom post (amber tip)
    o.append(box(0.08, 0.08, 0.26, (0.20, -0.88, 1.02), M['steel'], bevel=0.015))
    o.append(bar(0.10, 0.10, 0.04, (0.20, -0.88, 1.17), M['em_amber']))
    # card slot + cable gland on the cabinet front (greeble)
    o.append(bar(0.14, 0.025, 0.035, (1.22, -1.005, 0.74), M['steel']))
    o.append(cyl(0.035, 0.07, (0.36, -1.00, 0.13), M['rubber'], 'Y', 8))
    return o


def build_shutter():
    o = []
    # roll-shutter housing
    o.append(box(1.40, 0.22, 0.18, (0.78, -0.66, 0.99), M['dark'], bevel=0.025))
    o.append(bar(0.90, 0.02, 0.04, (0.78, -0.775, 0.99), M['em_red']))
    # shutter slats
    for i in range(8):
        z = 1.125 + i * 0.102
        o.append(box(1.30, 0.05, 0.085, (0.78, -0.632 - (0.012 if i % 2 else 0.0), z), M['steeldark'], bevel=0.012))
    o.append(box(1.34, 0.07, 0.06, (0.78, -0.625, 1.075), M['steel'], bevel=0.015))
    for sx in (-1, 1):
        o.append(box(0.055, 0.08, 0.90, (0.78 + sx * 0.67, -0.632, 1.50), M['steel'], bevel=0.012))
    # top lintel housing under the pocket lintel
    o.append(box(1.42, 0.24, 0.10, (0.78, -0.66, 1.94), M['dark'], bevel=0.02))
    # lock bar + hazard stripe on the shutter (greeble)
    o.append(bar(0.34, 0.04, 0.05, (0.78, -0.668, 1.075), M['steel']))
    o.append(bar(0.24, 0.025, 0.04, (0.78, -0.662, 1.855), M['hazard']))
    return o


# ================================================================ 9. Bunker_Canopy (+ frame, wings)
def build_canopy():
    o = []
    cx0, cx1 = -2.45, 1.45
    cxm = (cx0 + cx1) / 2
    # main slab + sloped top armor plate
    o.append(box(3.90, 1.80, 0.10, (cxm, -1.45, 2.37), M['graphite'], bevel=0.04, segments=2))
    o.append(box(3.66, 1.62, 0.07, (cxm, -1.45, 2.468), M['dark'], rot=(rad(6.5), 0, 0), bevel=0.03))
    # fascia beams
    o.append(box(3.94, 0.10, 0.20, (cxm, -2.34, 2.31), M['dark'], bevel=0.025))
    o.append(box(0.10, 1.80, 0.16, (cx0 + 0.02, -1.45, 2.34), M['dark'], bevel=0.025))
    o.append(box(0.10, 1.80, 0.16, (cx1 - 0.02, -1.45, 2.34), M['dark'], bevel=0.025))
    o.append(box(3.94, 0.10, 0.14, (cxm, -0.56, 2.33), M['dark'], bevel=0.025))
    # red front strip + hazard chevrons on the fascia
    o.append(bar(2.30, 0.035, 0.055, (-0.15, -2.395, 2.30), M['em_red']))
    for i in range(3):
        o.append(bar(0.16, 0.03, 0.08, (-1.95 + i * 0.24, -2.398, 2.30), M['hazard'], rot=(0, rad(38), 0)))
    # underside ribs + work light bar
    for rx in (-1.95, -0.50, 0.95):
        o.append(box(0.08, 1.70, 0.06, (rx, -1.45, 2.305), M['steeldark'], bevel=0.012))
    o.append(bar(2.20, 0.08, 0.03, (-0.45, -1.55, 2.30), M['em_cool']))
    o.append(box(2.30, 0.14, 0.05, (-0.45, -1.55, 2.325), M['dark'], bevel=0.012))
    # roof mounting clamps along the rear edge (greeble)
    for rx in (-2.10, -0.55, 1.05):
        o.append(box(0.14, 0.10, 0.10, (rx, -0.62, 2.34), M['steeldark'], bevel=0.015))
    return o


def build_canopy_frame():
    o = []
    # front posts with base plates, top caps and diagonal braces
    for px in (-2.30, 1.30):
        py = -2.18
        o.append(box(0.30, 0.30, 0.06, (px, py, 0.03), M['dark'], bevel=0.02))
        o.append(box(0.14, 0.14, 2.26, (px, py, 1.16), M['steeldark'], bevel=0.025, segments=2))
        o.append(box(0.20, 0.20, 0.06, (px, py, 2.29), M['steel'], bevel=0.015))
        o.append(tube((px, py + 0.04, 1.55), (px, py + 0.58, 2.30), 0.04, M['steel']))
        o.append(tube((px, py, 1.90), (px + (0.34 if px < 0 else -0.34), py, 2.32), 0.03, M['steeldark']))
        # anchor bolts + hazard band on the post foot (greeble)
        for bx in (-0.10, 0.10):
            o.append(cyl(0.022, 0.05, (px + bx, py - 0.09, 0.075), M['steel'], 'Z', 8))
        o.append(bar(0.15, 0.02, 0.10, (px, py - 0.075, 0.22), M['hazard']))
    # tie rods from post tops back to the canopy top
    o.append(tube((-2.28, -2.10, 2.20), (-2.20, -0.95, 2.52), 0.035, M['steel']))
    o.append(tube((1.28, -2.10, 2.20), (1.20, -0.95, 2.52), 0.035, M['steel']))
    # rear straps down to the wing roof
    for sx in (-1.20, 0.00):
        o.append(box(0.12, 0.12, 0.30, (sx, -0.63, 2.24), M['steel'], bevel=0.02))
    return o


def build_canopy_wings():
    o = []
    # two side armor wings extending the canopy, tilted down at the outer edge (new geometry, not duplicates)
    for sgn, edge in ((-1, -2.45), (1, 1.45)):
        wx = edge + sgn * 0.31
        tilt = (0, rad(12 * sgn), 0)
        # wing armor plate + sloped upper skin
        o.append(box(0.62, 1.72, 0.08, (wx, -1.45, 2.40), M['graphite'], rot=tilt, bevel=0.03, segments=2))
        o.append(box(0.56, 1.58, 0.05, (wx, -1.45, 2.455), M['dark'], rot=(rad(6.5), rad(12 * sgn), 0), bevel=0.025))
        # front edge beam + hazard chevrons + outer red edge strip
        o.append(box(0.62, 0.08, 0.16, (wx, -2.32, 2.355), M['dark'], rot=tilt, bevel=0.02))
        for i in range(2):
            o.append(bar(0.15, 0.03, 0.08, (wx + sgn * (0.15 - i * 0.20), -2.365, 2.36), M['hazard'], rot=(0, rad(38), 0)))
        o.append(bar(0.05, 1.50, 0.045, (wx + sgn * 0.285, -1.45, 2.375), M['em_red'], rot=tilt))
        # hinge brackets on the canopy edge + underside rib
        for hy in (-2.05, -0.85):
            o.append(box(0.14, 0.18, 0.12, (edge - sgn * 0.02, hy, 2.365), M['steeldark'], bevel=0.02))
        o.append(box(0.46, 0.07, 0.06, (wx, -2.18, 2.34), M['steeldark'], rot=tilt, bevel=0.012))
        # diagonal support strut down to the canopy frame post line
        o.append(tube((wx + sgn * 0.20, -2.18, 2.31), (wx - sgn * 0.46, -2.18, 1.78), 0.03, M['steel'], 8))
    return o


# ================================================================ 10. Bunker_VentStack
def build_vent_stack():
    o = []
    fx, fy = -3.38, -0.21
    # ducted base
    o.append(box(0.84, 0.84, 0.55, (fx, fy, 0.275), M['graphite'], bevel=0.04, segments=2))
    o.append(box(0.90, 0.90, 0.10, (fx, fy, 0.05), M['dark'], bevel=0.025))
    for i in range(3):
        o.append(bar(0.52, 0.03, 0.07, (fx, fy - 0.432, 0.18 + i * 0.12), M['steel']))
    o.append(bar(0.42, 0.02, 0.07, (fx, fy - 0.435, 0.49), M['hazard']))
    # flue + ribs + glow band
    o.append(cyl(0.27, 1.55, (fx, fy, 1.30), M['steeldark'], 'Z', 16, 0.02))
    for zz in (0.75, 1.62, 1.92):
        o.append(torus(0.275, 0.035, (fx, fy, zz), M['steel'], 'Z', 18, 6))
    o.append(cyl(0.286, 0.07, (fx, fy, 1.34), M['em_red'], 'Z', 18))
    # bypass pipe + thin vent pipe
    o.append(tube((fx + 0.28, fy - 0.28, 0.55), (fx + 0.28, fy - 0.28, 1.55), 0.06, M['steeldark']))
    o.append(tube((fx + 0.28, fy - 0.28, 1.55), (fx + 0.20, fy - 0.20, 1.90), 0.06, M['steeldark']))
    o.append(tube((fx - 0.34, fy - 0.30, 0.55), (fx - 0.34, fy - 0.30, 1.92), 0.05, M['steel']))
    o.append(sphere(0.05, (fx - 0.34, fy - 0.30, 1.96), M['em_amber'], 6))
    # rear duct into the tower
    o.append(box(0.50, 0.34, 0.42, (fx, fy + 0.49, 0.92), M['dark'], bevel=0.03))
    # service hatch + status LED on the west face of the base (greeble)
    o.append(box(0.06, 0.20, 0.16, (fx - 0.445, fy + 0.10, 0.36), M['dark'], bevel=0.015))
    o.append(bar(0.02, 0.10, 0.05, (fx - 0.48, fy + 0.10, 0.38), M['em_teal']))
    return o


def build_vent_cap():
    o = []
    fx, fy = -3.38, -0.21
    # embers under the cap, cap and hat
    o.append(cyl(0.20, 0.03, (fx, fy, 2.085), M['em_red'], 'Z', 14))
    o.append(cone(0.36, 0.14, 0.20, (fx, fy, 2.19), M['dark'], 16))
    o.append(cyl(0.15, 0.07, (fx, fy, 2.32), M['steel'], 'Z', 12))
    for i in range(3):
        a = i * 2 * math.pi / 3 + 0.4
        px, py = fx + math.cos(a) * 0.33, fy + math.sin(a) * 0.33
        o.append(tube((px, py, 2.06), (px * 0.75 + fx * 0.25, py * 0.75 + fy * 0.25, 2.22), 0.028, M['steel']))
    # red beacon band + hot finial (new emissive detail)
    o.append(torus(0.155, 0.022, (fx, fy, 2.30), M['em_red'], 'Z', 16, 6))
    o.append(sphere(0.045, (fx, fy, 2.38), M['em_redhot'], 6))
    return o


# ================================================================ 11. Bunker_CableRig (+ tray)
def build_cable_rig():
    o = []
    # tower junction plate + sockets
    o.append(box(0.07, 0.54, 0.40, (-1.385, 0.55, 3.20), M['dark'], bevel=0.02))
    for i, yy in enumerate((0.40, 0.50, 0.60, 0.70)):
        o.append(cyl(0.05, 0.08, (-1.335, yy, 3.20 - i * 0.03), M['steel'], 'X', 10))
    # status LEDs on the junction plate (greeble)
    o.append(bar(0.025, 0.07, 0.035, (-1.345, 0.33, 3.36), M['em_teal']))
    o.append(bar(0.025, 0.07, 0.035, (-1.345, 0.77, 3.36), M['em_amber']))
    # 4 main conduits tower -> roof terminal box
    starts = [(-1.34, 0.40, 3.26), (-1.34, 0.50, 3.20), (-1.34, 0.60, 3.14), (-1.34, 0.70, 3.22)]
    ends = [(-0.56, 0.40, 2.35), (-0.56, 0.50, 2.39), (-0.56, 0.60, 2.33), (-0.56, 0.70, 2.37)]
    for i, (s, e) in enumerate(zip(starts, ends)):
        r = 0.055 if i < 2 else 0.045
        o.append(tube(s, e, r, M['rubber'] if i != 2 else M['steel'], 10))
    # mid clamp bar across the run (rotated to follow slope in XZ)
    o.append(box(0.08, 0.46, 0.08, (-0.95, 0.55, 2.80), M['steel'], rot=(0, rad(46.0), 0), bevel=0.015))
    # vertical drops on the tower east face
    for yy, rr in ((0.42, 0.05), (0.68, 0.045)):
        o.append(tube((-1.36, yy, 3.00), (-1.36, yy, 2.18), rr, M['rubber'], 10))
    o.append(box(0.09, 0.42, 0.12, (-1.36, 0.55, 2.15), M['steeldark'], bevel=0.02))
    return o


def build_cable_tray():
    o = []
    # roof terminal box + sockets + status strip
    o.append(box(0.46, 0.54, 0.22, (-0.55, 0.55, 2.22), M['dark'], bevel=0.03, segments=2))
    for cy in (0.40, 0.50, 0.60, 0.70):
        o.append(box(0.11, 0.08, 0.05, (-0.55, cy, 2.345), M['steel'], bevel=0.012))
    o.append(bar(0.30, 0.02, 0.04, (-0.55, 0.275, 2.24), M['em_red']))
    # 4 runs over the front parapet to the canopy top
    r_starts = [(-0.55, 0.28, 2.26), (-0.48, 0.28, 2.20), (-0.62, 0.28, 2.22), (-0.41, 0.28, 2.18)]
    r_ends = [(-0.78, -0.82, 2.56), (-0.50, -0.82, 2.53), (-1.02, -0.82, 2.55), (-0.26, -0.82, 2.52)]
    for i, (s, e) in enumerate(zip(r_starts, r_ends)):
        o.append(tube(s, e, 0.048 if i < 2 else 0.04, M['rubber'] if i < 3 else M['steel'], 10))
    o.append(box(0.56, 0.09, 0.10, (-0.64, -0.82, 2.50), M['steeldark'], bevel=0.02))
    # ladder tray under the run: two steel rails + four rungs (new geometry)
    for rx in (-0.88, -0.22):
        o.append(tube((rx, 0.30, 2.225), (rx, -0.84, 2.525), 0.02, M['steeldark'], 6))
    for k in range(4):
        t = (k + 1) / 5.0
        ry = 0.30 - 1.14 * t
        rz = 2.225 + 0.30 * t
        o.append(tube((-0.88, ry, rz), (-0.22, ry, rz), 0.014, M['steel'], 6))
    # tray end brackets on the roof
    for rx in (-0.88, -0.22):
        o.append(box(0.10, 0.12, 0.10, (rx, 0.30, 2.19), M['steeldark'], bevel=0.015))
    return o


# ================================================================ 12. Village_Kiosk (+ awning)
def build_kiosk():
    o = []
    kx = -4.35
    # body + plinth + roof slab
    o.append(box(1.62, 1.32, 0.14, (kx, -1.55, 0.07), M['dark'], bevel=0.03))
    o.append(box(1.50, 1.20, 2.20, (kx, -1.55, 1.10), M['graphite'], bevel=0.045, segments=2))
    o.append(box(1.80, 1.50, 0.12, (kx, -1.57, 2.26), M['dark'], bevel=0.04, segments=2))
    # roof vent unit
    o.append(box(0.50, 0.42, 0.22, (-4.72, -1.36, 2.43), M['steeldark'], bevel=0.03))
    for i in range(3):
        o.append(bar(0.40, 0.03, 0.045, (-4.72, -1.578, 2.37 + i * 0.06), M['steel']))
    # serving window recess + shutter slats + frame
    o.append(box(0.94, 0.05, 0.74, (kx, -2.165, 1.50), M['dark'], bevel=0.02))
    for i in range(5):
        o.append(box(0.86, 0.035, 0.105, (kx, -2.19, 1.22 + i * 0.14), M['steeldark'], bevel=0.012))
    o.append(box(0.10, 0.09, 0.84, (kx - 0.50, -2.18, 1.50), M['steel'], bevel=0.015))
    o.append(box(0.10, 0.09, 0.84, (kx + 0.50, -2.18, 1.50), M['steel'], bevel=0.015))
    o.append(box(1.10, 0.09, 0.08, (kx, -2.18, 1.92), M['steel'], bevel=0.015))
    # projecting counter shelf + red lip + brackets
    o.append(box(1.06, 0.26, 0.055, (kx, -2.27, 1.08), M['steel'], bevel=0.02))
    o.append(bar(0.92, 0.025, 0.035, (kx, -2.395, 1.045), M['em_red']))
    for bx in (-0.40, 0.40):
        o.append(tube((kx + bx, -2.16, 0.86), (kx + bx, -2.34, 1.04), 0.025, M['steel']))
    # lower front panels + vent
    for px in (-0.34, 0.34):
        o.append(box(0.56, 0.035, 0.60, (kx + px, -2.165, 0.52), M['steeldark'], bevel=0.015))
    o.append(bar(0.30, 0.03, 0.035, (kx - 0.34, -2.19, 0.60), M['steel']))
    # vertical red sign on the right-front corner
    sx, sy = -3.72, -2.36
    o.append(box(0.24, 0.08, 1.42, (sx, sy, 1.72), M['redarmor'], bevel=0.02))
    for i in range(4):
        o.append(bar(0.13, 0.02, 0.21, (sx, sy - 0.045, 1.25 + i * 0.28), M['em_red']))
    o.append(bar(0.09, 0.02, 0.09, (sx, sy - 0.045, 1.09), M['em_teal']))
    o.append(box(0.11, 0.05, 0.12, (sx, sy, 2.47), M['dark'], bevel=0.015))
    for zz in (2.13, 2.42):
        o.append(tube((sx, -2.31, zz), (sx, sy - 0.02, zz + 0.02), 0.022, M['steel']))
    # east-side pipes, electrical box and seams (faces the plaza)
    for py, rr in ((-1.12, 0.045), (-1.28, 0.04)):
        o.append(tube((-3.585, py, 0.15), (-3.585, py, 2.22), rr, M['steeldark']))
    o.append(box(0.07, 0.30, 0.42, (-3.59, -1.72, 1.20), M['dark'], bevel=0.02))
    o.append(bar(0.03, 0.20, 0.04, (-3.56, -1.72, 1.32), M['em_red']))
    o.append(box(0.05, 0.86, 0.07, (-3.59, -1.55, 1.86), M['steeldark'], bevel=0.015))
    o.append(box(0.05, 0.86, 0.07, (-3.59, -1.55, 0.55), M['steeldark'], bevel=0.015))
    # roof beacon
    o.append(sphere(0.055, (-3.62, -2.22, 2.37), M['em_redhot'], 6))
    # crate stack beside the east wall
    o.append(box(0.42, 0.42, 0.42, (-3.42, -1.10, 0.21), M['steeldark'], rot=(0, 0, rad(6)), bevel=0.03))
    o.append(box(0.40, 0.42, 0.05, (-3.42, -1.10, 0.40), M['dark'], rot=(0, 0, rad(6)), bevel=0.015))
    o.append(box(0.34, 0.34, 0.30, (-3.44, -1.08, 0.57), M['graphite'], rot=(0, 0, rad(22)), bevel=0.025))
    o.append(bar(0.20, 0.02, 0.08, (-3.44, -1.255, 0.58), M['hazard'], rot=(0, 0, rad(22))))
    return o


def build_kiosk_awning():
    o = []
    kx = -4.35
    # sloped awning over the window + red edge
    o.append(box(1.16, 0.50, 0.05, (kx, -2.32, 2.02), M['dark'], rot=(rad(14), 0, 0), bevel=0.02))
    o.append(bar(1.08, 0.03, 0.04, (kx, -2.565, 1.955), M['em_red']))
    # steel support arms from the kiosk face to the awning front corners + header bar
    for bx in (-0.46, 0.46):
        o.append(tube((kx + bx, -2.16, 1.86), (kx + bx, -2.54, 1.99), 0.025, M['steel'], 8))
    o.append(bar(0.90, 0.03, 0.035, (kx, -2.20, 1.93), M['steeldark']))
    return o


# ================================================================ 13. Village_Arcade
def build_arcade():
    o = []
    ax = 4.15
    # body, plinth, roof slab
    o.append(box(2.32, 1.92, 0.16, (ax, 0.35, 0.08), M['dark'], bevel=0.03))
    o.append(box(2.20, 1.80, 2.30, (ax, 0.35, 1.15), M['graphite'], bevel=0.045, segments=2))
    o.append(box(2.34, 1.94, 0.12, (ax, 0.35, 2.36), M['dark'], bevel=0.04, segments=2))
    # roof AC box
    o.append(box(0.52, 0.46, 0.20, (4.92, 0.82, 2.52), M['steeldark'], bevel=0.03))
    for i in range(3):
        o.append(bar(0.42, 0.03, 0.04, (4.92, 0.60, 2.46 + i * 0.055), M['steel']))
    # storefront recess + pilasters + step
    o.append(box(1.62, 0.07, 1.56, (ax, -0.555, 1.26), M['dark'], bevel=0.025))
    for px in (-1.02, 1.02):
        o.append(box(0.14, 0.10, 2.28, (ax + px, -0.57, 1.14), M['steeldark'], bevel=0.025))
    o.append(box(1.96, 0.36, 0.08, (ax, -0.72, 0.05), M['basalt'], bevel=0.02))
    # three vertical light bars inside the storefront recess
    for bx, mat in ((-0.48, M['em_red']), (0.0, M['em_red']), (0.48, M['em_red'])):
        o.append(box(0.18, 0.05, 1.14, (ax + bx, -0.60, 1.34), mat, bevel=0.02))
        o.append(bar(0.10, 0.025, 0.10, (ax + bx, -0.63, 0.86), M['em_amber']))
    o.append(box(1.56, 0.12, 0.07, (ax, -0.60, 0.56), M['steel'], bevel=0.015))
    o.append(box(1.50, 0.20, 0.05, (ax, -0.66, 0.70), M['dark'], bevel=0.015))
    # sloped awning + red edge strip + support arms
    o.append(box(2.36, 0.80, 0.06, (ax, -0.86, 2.14), M['dark'], rot=(rad(12), 0, 0), bevel=0.025, segments=2))
    o.append(bar(2.20, 0.03, 0.045, (ax, -1.255, 2.035), M['em_red']))
    for sx in (-0.90, 0.90):
        o.append(tube((ax + sx, -0.55, 1.84), (ax + sx, -1.20, 2.04), 0.03, M['steel']))
    o.append(bar(1.20, 0.05, 0.035, (ax, -0.58, 2.24), M['steeldark']))
    # west side wall (x=3.05): vents, red strip, pipe
    o.append(box(0.07, 0.92, 0.72, (3.03, 0.48, 1.32), M['dark'], bevel=0.025))
    for i in range(4):
        o.append(bar(0.04, 0.80, 0.055, (2.995, 0.48, 1.08 + i * 0.16), M['steel']))
    o.append(bar(0.05, 0.07, 1.16, (3.02, -0.34, 1.56), M['em_red']))
    o.append(tube((3.02, 0.98, 0.14), (3.02, 0.98, 2.28), 0.045, M['steeldark']))
    o.append(box(0.07, 0.20, 0.20, (3.02, 0.98, 0.30), M['dark'], bevel=0.02))
    # east side wall (x=5.25): AC unit + amber lamp
    o.append(box(0.12, 0.74, 0.50, (5.30, 0.62, 1.58), M['steeldark'], bevel=0.03))
    for i in range(3):
        o.append(bar(0.03, 0.60, 0.05, (5.365, 0.62, 1.42 + i * 0.10), M['steel']))
    o.append(bar(0.05, 0.22, 0.06, (5.27, -0.30, 1.92), M['em_amber']))
    # rear service door
    o.append(box(0.80, 0.06, 1.88, (4.30, 1.26, 0.96), M['dark'], bevel=0.02))
    o.append(bar(0.56, 0.03, 0.05, (4.30, 1.30, 1.28), M['steel']))
    o.append(bar(0.08, 0.03, 0.16, (4.62, 1.30, 1.00), M['steel']))
    return o


def build_arcade_sign():
    o = []
    ax = 4.15
    # roof sign housing + 3 red bars
    o.append(box(1.74, 0.16, 0.52, (ax, -0.56, 2.64), M['dark'], bevel=0.03, segments=2))
    o.append(box(1.82, 0.06, 0.06, (ax, -0.56, 2.92), M['steeldark'], bevel=0.015))
    for bx in (-0.55, 0.0, 0.55):
        o.append(bar(0.40, 0.03, 0.11, (ax + bx, -0.65, 2.64), M['em_red']))
    for sx in (-0.84, 0.84):
        o.append(box(0.09, 0.22, 0.42, (ax + sx, -0.56, 2.64), M['steeldark'], bevel=0.02))
    # roof mounting legs + rear service cover (greeble)
    for sx in (-0.60, 0.60):
        o.append(box(0.08, 0.10, 0.16, (ax + sx, -0.44, 2.44), M['steeldark'], bevel=0.015))
    o.append(box(0.52, 0.04, 0.14, (ax, -0.475, 2.60), M['steeldark'], bevel=0.015))
    o.append(bar(0.34, 0.02, 0.04, (ax, -0.50, 2.60), M['em_teal']))
    return o


# ================================================================ 14. Village_WatchTower
def build_watchtower():
    o = []
    cx, cy = 4.25, 2.00
    # base pad + anchors
    o.append(box(1.10, 1.10, 0.20, (cx, cy, 0.10), M['dark'], bevel=0.03))
    o.append(bar(0.70, 0.02, 0.07, (cx, cy - 0.555, 0.11), M['hazard']))
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(box(0.24, 0.24, 0.12, (cx + sx * 0.40, cy + sy * 0.40, 0.24), M['steeldark'], bevel=0.02))

    def hw(z):
        return 0.40 - 0.10 * (z - 0.20) / 3.10

    # 4 tapering legs
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(tube((cx + sx * 0.40, cy + sy * 0.40, 0.20), (cx + sx * 0.30, cy + sy * 0.30, 3.32), 0.05, M['steeldark'], 8))
    # horizontal rings at z = 1.30 and 2.30
    for z in (1.30, 2.30):
        w = hw(z)
        o.append(box(2 * w, 0.05, 0.05, (cx, cy - w, z), M['steel'], bevel=0.01))
        o.append(box(2 * w, 0.05, 0.05, (cx, cy + w, z), M['steel'], bevel=0.01))
        o.append(box(0.05, 2 * w, 0.05, (cx - w, cy, z), M['steel'], bevel=0.01))
        o.append(box(0.05, 2 * w, 0.05, (cx + w, cy, z), M['steel'], bevel=0.01))
    # X-braces per face, per storey (single alternating diagonal, doubled on the lowest storey)
    storeys = [(0.26, 1.28), (1.32, 2.28), (2.32, 3.26)]
    for si, (z0, z1) in enumerate(storeys):
        w0, w1 = hw(z0), hw(z1)
        for face in range(4):
            for d in ((0, 1) if si == 0 else (si % 2,)):
                for sgn in ((-1, 1) if si == 0 else (1,)):
                    a0, b0 = (-w0, w0) if (d + face) % 2 == 0 else (w0, -w0)
                    if sgn < 0:
                        a0, b0 = b0, a0
                    if face == 0:      # front  y = cy - w
                        p0 = (cx + a0, cy - w0, z0); p1 = (cx + b0 * w1 / w0, cy - w1, z1)
                    elif face == 1:    # back   y = cy + w
                        p0 = (cx + a0, cy + w0, z0); p1 = (cx + b0 * w1 / w0, cy + w1, z1)
                    elif face == 2:    # left   x = cx - w
                        p0 = (cx - w0, cy + a0, z0); p1 = (cx - w1, cy + b0 * w1 / w0, z1)
                    else:              # right  x = cx + w
                        p0 = (cx + w0, cy + a0, z0); p1 = (cx + w1, cy + b0 * w1 / w0, z1)
                    o.append(tube(p0, p1, 0.028, M['steeldark'], 6))
    # platform + cross beams
    o.append(box(1.06, 1.06, 0.10, (cx, cy, 3.35), M['graphite'], bevel=0.03, segments=2))
    for a in (-0.36, 0.36):
        o.append(box(1.06, 0.08, 0.08, (cx, cy + a, 3.27), M['steeldark'], bevel=0.015))
        o.append(box(0.08, 1.06, 0.08, (cx + a, cy, 3.27), M['steeldark'], bevel=0.015))
    o.append(bar(0.60, 0.025, 0.05, (cx, cy - 0.535, 3.35), M['em_red']))
    # railing
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(box(0.055, 0.055, 0.38, (cx + sx * 0.48, cy + sy * 0.48, 3.59), M['steel'], bevel=0.01))
    for a in (-0.48, 0.48):
        o.append(box(1.00, 0.045, 0.045, (cx, cy + a, 3.76), M['steel'], bevel=0.01))
        o.append(box(0.045, 1.00, 0.045, (cx + a, cy, 3.76), M['steel'], bevel=0.01))
        o.append(box(1.00, 0.03, 0.03, (cx, cy + a, 3.57), M['steeldark']))
        o.append(box(0.03, 1.00, 0.03, (cx + a, cy, 3.57), M['steeldark']))
    # equipment cabin
    o.append(box(0.52, 0.46, 0.50, (cx - 0.18, cy + 0.10, 3.65), M['dark'], bevel=0.03, segments=2))
    o.append(bar(0.30, 0.02, 0.05, (cx - 0.18, cy - 0.14, 3.78), M['em_red']))
    for i in range(3):
        o.append(bar(0.30, 0.02, 0.035, (cx - 0.18, cy - 0.14, 3.54 + i * 0.055), M['steel']))
    # relay mast, sensor drum, beacon
    o.append(tube((cx + 0.20, cy + 0.10, 3.40), (cx + 0.20, cy + 0.10, 4.24), 0.035, M['steel'], 8))
    o.append(cyl(0.10, 0.12, (cx + 0.20, cy - 0.02, 3.86), M['steeldark'], 'Y', 12, 0.015))
    o.append(torus(0.11, 0.02, (cx + 0.20, cy - 0.085, 3.86), M['em_red'], 'Y', 14, 5))
    o.append(sphere(0.075, (cx + 0.20, cy + 0.10, 4.31), M['em_redhot'], 12))
    o.append(tube((cx + 0.20, cy + 0.10, 4.05), (cx + 0.42, cy + 0.10, 4.16), 0.018, M['steel'], 6))
    o.append(sphere(0.028, (cx + 0.43, cy + 0.10, 4.165), M['em_amber'], 6))
    # ladder on the east face
    for sy in (-0.14, 0.14):
        o.append(tube((cx + 0.46, cy + sy, 0.22), (cx + 0.36, cy + sy, 3.30), 0.022, M['steel'], 6))
    for i in range(8):
        t = (i + 0.5) / 8
        lx = cx + 0.46 - 0.10 * t
        o.append(tube((lx, cy - 0.14, 0.22 + t * 3.08), (lx, cy + 0.14, 0.22 + t * 3.08), 0.018, M['steeldark'], 6))
    return o


# ================================================================ 15. Village_GateArch (+ lintel, leaves)
def build_gate():
    o = []
    gx, gy = 0.45, -3.65
    lx, rx = gx - 1.73, gx + 1.73
    # pillars + bases
    for px in (lx, rx):
        o.append(box(0.50, 0.60, 0.22, (px, gy, 0.11), M['dark'], bevel=0.03))
        o.append(box(0.36, 0.46, 2.85, (px, gy, 1.425), M['graphite'], bevel=0.04, segments=2))
        # hazard bands + steel edge trims on the front face
        for zz in (0.62, 1.02, 1.42):
            o.append(bar(0.30, 0.025, 0.15, (px, gy - 0.245, zz), M['hazard']))
        for ex in (-0.15, 0.15):
            o.append(box(0.05, 0.05, 2.70, (px + ex, gy - 0.245, 1.44), M['steel'], bevel=0.01))
        # rear face vents
        for zz in (0.70, 0.86):
            o.append(bar(0.26, 0.025, 0.06, (px, gy + 0.245, zz), M['steel']))
        # amber strip on the pillar base (greeble)
        o.append(bar(0.30, 0.025, 0.05, (px, gy - 0.312, 0.19), M['em_amber']))
    # side armor fins on the outer pillar faces
    o.append(box(0.10, 0.38, 0.90, (lx - 0.21, gy, 2.35), M['dark'], bevel=0.025))
    o.append(box(0.10, 0.38, 0.90, (rx + 0.21, gy, 2.35), M['dark'], bevel=0.025))
    # rear support struts
    for px in (lx, rx):
        o.append(tube((px, gy + 0.22, 2.35), (px, gy + 0.60, 0.06), 0.05, M['steeldark'], 8))
        o.append(box(0.26, 0.26, 0.08, (px, gy + 0.60, 0.04), M['dark'], bevel=0.02))
    # threshold plate + red line
    o.append(box(3.10, 0.24, 0.03, (gx, gy, 0.018), M['steeldark'], bevel=0.012))
    o.append(bar(2.70, 0.05, 0.02, (gx, gy, 0.04), M['em_red']))
    # small teal access panel on the left pillar
    o.append(box(0.05, 0.26, 0.46, (lx - 0.20, gy, 1.86), M['steeldark'], bevel=0.02))
    o.append(bar(0.02, 0.18, 0.10, (lx - 0.228, gy, 1.96), M['em_teal']))
    return o


def build_gate_lintel():
    o = []
    gx, gy = 0.45, -3.65
    lx, rx = gx - 1.73, gx + 1.73
    # lintel + armor plate + red signal strip + amber end caps
    o.append(box(4.10, 0.56, 0.46, (gx, gy, 2.93), M['graphite'], bevel=0.05, segments=2))
    o.append(box(3.40, 0.07, 0.34, (gx, gy - 0.30, 2.94), M['dark'], bevel=0.03))
    o.append(bar(3.00, 0.035, 0.10, (gx, gy - 0.34, 2.94), M['em_red']))
    for ex in (-1.63, 1.63):
        o.append(bar(0.16, 0.035, 0.10, (gx + ex, gy - 0.34, 2.94), M['em_amber']))
    o.append(box(3.10, 0.50, 0.07, (gx, gy, 3.185), M['dark'], bevel=0.025))
    # top beacons
    o.append(box(0.16, 0.16, 0.10, (gx, gy, 3.27), M['em_redhot'], bevel=0.02))
    for px in (lx, rx):
        o.append(cyl(0.09, 0.08, (px, gy, 3.19), M['steeldark'], 'Z', 10, 0.015))
        o.append(sphere(0.062, (px, gy, 3.26), M['em_redhot'], 6))
    # hanging signal unit in the portal
    for hx in (-0.18, 0.18):
        o.append(tube((gx + hx, gy, 2.70), (gx + hx, gy, 2.555), 0.022, M['steel'], 6))
    o.append(box(0.56, 0.10, 0.26, (gx, gy, 2.43), M['dark'], bevel=0.02))
    o.append(bar(0.44, 0.025, 0.08, (gx, gy - 0.062, 2.45), M['em_red']))
    o.append(bar(0.30, 0.025, 0.035, (gx, gy - 0.062, 2.34), M['steel']))
    # sensor pod + rear status strip under the lintel (greeble)
    o.append(box(0.20, 0.12, 0.10, (gx + 0.86, gy, 2.67), M['dark'], bevel=0.015))
    o.append(bar(0.12, 0.02, 0.04, (gx + 0.86, gy - 0.066, 2.67), M['em_red']))
    o.append(bar(0.90, 0.025, 0.045, (gx - 0.70, gy + 0.292, 2.94), M['em_teal']))
    return o


def build_gate_leaves():
    o = []
    gx, gy = 0.45, -3.65
    lx, rx = gx - 1.73, gx + 1.73

    def leaf(hx, hy, th_deg, front):
        th = rad(th_deg)
        ux, uy = math.cos(th), math.sin(th)
        vx, vy = -math.sin(th), math.cos(th)
        w = 0.92
        cx = hx + ux * (w / 2 + 0.05)
        cy = hy + uy * (w / 2 + 0.05)
        rot = (0, 0, th)

        def at(du, dv, z):
            return (cx + ux * du + vx * dv, cy + uy * du + vy * dv, z)

        o.append(box(w, 0.09, 2.05, at(0, 0, 1.06), M['graphite'], rot=rot, bevel=0.03, segments=2))
        o.append(box(w - 0.06, 0.05, 0.30, at(0, 0, 1.83), M['dark'], rot=rot, bevel=0.02))
        o.append(box(w - 0.06, 0.05, 0.24, at(0, 0, 0.28), M['dark'], rot=rot, bevel=0.02))
        for k in range(3):
            o.append(bar(0.15, 0.03, 0.10, at(-0.26 + k * 0.26, front * 0.062, 1.02), M['hazard'], rot=(0, rad(38), th)))
        o.append(bar(0.05, 0.03, 1.24, at(-0.33, front * 0.062, 1.10), M['em_red'], rot=rot))
        o.append(bar(0.035, 0.03, 0.22, at(0.30, front * 0.062, 1.70), M['em_amber'], rot=rot))
        for z in (0.58, 1.72):
            o.append(cyl(0.055, 0.24, at(-w / 2, 0, z), M['steel'], 'Z', 10, 0.01))
        o.append(tube(at(-0.36, -front * 0.05, 1.05), at(0.34, -front * 0.05, 1.05), 0.022, M['steeldark'], 6))
        o.append(box(0.16, 0.10, 0.10, at(-0.34, 0, 0.15), M['steeldark'], rot=rot, bevel=0.015))
        o.append(cyl(0.07, 0.05, at(-0.34, 0, 0.09), M['rubber'], 'Z', 10))

    # left leaf hinged on the inner rear edge of the left pillar, swung open into the plaza
    leaf(lx + 0.20, gy + 0.25, 60.0, -1)
    # right leaf mirrored on the right pillar
    leaf(rx - 0.20, gy + 0.25, 120.0, 1)
    return o


# ================================================================ 16. Village_Props
def build_props():
    o = []
    # crate stack + survey drone
    ax, ay = -1.92, -1.22
    o.append(box(0.56, 0.56, 0.46, (ax, ay, 0.23), M['steeldark'], bevel=0.03, segments=2))
    o.append(box(0.58, 0.50, 0.06, (ax, ay, 0.44), M['dark'], bevel=0.015))
    o.append(bar(0.24, 0.02, 0.11, (ax, ay - 0.29, 0.25), M['hazard']))
    o.append(box(0.42, 0.42, 0.36, (ax + 0.02, ay - 0.02, 0.65), M['graphite'], rot=(0, 0, rad(18)), bevel=0.025))
    o.append(bar(0.30, 0.02, 0.07, (ax + 0.02, ay - 0.225, 0.66), M['em_amber'], rot=(0, 0, rad(18))))
    dx, dy = ax + 0.02, ay - 0.02
    o.append(box(0.20, 0.20, 0.07, (dx, dy, 0.875), M['dark'], bevel=0.02))
    o.append(box(0.10, 0.06, 0.04, (dx, dy - 0.11, 0.865), M['em_red'], bevel=0.01))
    for i in range(4):
        a = math.pi / 4 + i * math.pi / 2
        px, py = dx + math.cos(a) * 0.17, dy + math.sin(a) * 0.17
        o.append(tube((dx, dy, 0.90), (px, py, 0.93), 0.013, M['steeldark'], 6))
        o.append(cyl(0.085, 0.014, (px, py, 0.94), M['rubber'], 'Z', 12))
        o.append(cyl(0.03, 0.02, (px, py, 0.95), M['steel'], 'Z', 8))
    for sx in (-0.07, 0.07):
        for sy in (-0.07, 0.07):
            o.append(tube((dx + sx, dy + sy, 0.84), (dx + sx * 1.5, dy + sy * 1.5, 0.825), 0.012, M['steel'], 6))
    # crate B with red tape
    o.append(box(0.46, 0.46, 0.40, (-0.50, -1.16, 0.20), M['steeldark'], rot=(0, 0, rad(-10)), bevel=0.03))
    o.append(box(0.48, 0.48, 0.05, (-0.50, -1.16, 0.385), M['dark'], rot=(0, 0, rad(-10)), bevel=0.015))
    o.append(bar(0.09, 0.48, 0.41, (-0.50, -1.16, 0.20), M['redarmor'], rot=(0, 0, rad(-10))))
    # drums
    o.append(cyl(0.21, 0.62, (-1.05, -1.72, 0.31), M['graphite'], 'Z', 14, 0.02))
    for zz in (0.13, 0.49):
        o.append(torus(0.214, 0.022, (-1.05, -1.72, zz), M['steel'], 'Z', 16, 6))
    o.append(cyl(0.214, 0.13, (-1.05, -1.72, 0.39), M['hazard'], 'Z', 14))
    o.append(cyl(0.17, 0.03, (-1.05, -1.72, 0.63), M['dark'], 'Z', 12))
    o.append(cyl(0.19, 0.58, (-0.68, -1.95, 0.29), M['redarmor'], 'Z', 14, 0.02))
    for zz in (0.12, 0.46):
        o.append(torus(0.194, 0.02, (-0.68, -1.95, zz), M['steel'], 'Z', 16, 6))
    o.append(cyl(0.152, 0.03, (-0.68, -1.95, 0.59), M['dark'], 'Z', 12))
    # standing cable spool
    sx, sy = -2.50, -1.78
    for px in (sx - 0.17, sx + 0.17):
        o.append(cyl(0.34, 0.06, (px, sy, 0.34), M['steeldark'], 'X', 16, 0.015))
    o.append(cyl(0.15, 0.34, (sx, sy, 0.34), M['graphite'], 'X', 12))
    for px, rr in ((sx - 0.08, 0.27), (sx, 0.25), (sx + 0.08, 0.23)):
        o.append(torus(rr, 0.035, (px, sy, 0.34), M['rubber'], 'X', 16, 6))
    for px in (sx - 0.17, sx + 0.17):
        o.append(box(0.10, 0.46, 0.06, (px, sy, 0.03), M['dark'], bevel=0.015))
    # barriers
    def barrier(bx, by, ang, flip=1):
        rot = (0, 0, rad(ang))
        o.append(box(0.86, 0.16, 0.42, (bx, by, 0.25), M['rim'], rot=rot, bevel=0.03))
        o.append(box(0.96, 0.30, 0.09, (bx, by, 0.045), M['dark'], rot=rot, bevel=0.02))
        c, s = math.cos(rad(ang)), math.sin(rad(ang))
        fx, fy = bx + 0.10 * s * flip, by - 0.10 * c * flip
        o.append(bar(0.44, 0.025, 0.15, (fx, fy, 0.29), M['hazard'], rot=rot))
        rx, ry = bx - 0.22 * c, by - 0.22 * s
        o.append(bar(0.10, 0.025, 0.06, (rx + 0.10 * s * flip, ry - 0.10 * c * flip, 0.36), M['em_red'], rot=rot))
        o.append(box(0.10, 0.20, 0.05, (bx - 0.34 * c, by - 0.34 * s, 0.48), M['steeldark'], rot=rot, bevel=0.012))

    barrier(0.12, -2.52, 12, 1)
    barrier(-2.20, -2.66, -22, 1)
    # caged generator
    gx, gy = -0.02, -1.42
    o.append(box(0.56, 0.40, 0.42, (gx, gy, 0.24), M['graphite'], bevel=0.03, segments=2))
    for sx in (-0.26, 0.26):
        o.append(box(0.06, 0.46, 0.06, (gx + sx, gy, 0.03), M['dark'], bevel=0.015))
    for sx in (-0.27, 0.27):
        for sy in (-0.18, 0.18):
            o.append(box(0.05, 0.05, 0.38, (gx + sx, gy + sy, 0.40), M['steel'], bevel=0.012))
    for sy in (-0.18, 0.18):
        o.append(box(0.60, 0.05, 0.05, (gx, gy + sy, 0.59), M['steel'], bevel=0.012))
    o.append(box(0.40, 0.03, 0.28, (gx, gy - 0.205, 0.27), M['dark'], bevel=0.015))
    for i in range(4):
        o.append(bar(0.32, 0.025, 0.045, (gx, gy - 0.225, 0.17 + i * 0.07), M['steel']))
    o.append(box(0.16, 0.035, 0.12, (gx + 0.17, gy - 0.215, 0.50), M['dark'], bevel=0.012))
    o.append(bar(0.05, 0.02, 0.035, (gx + 0.13, gy - 0.237, 0.52), M['em_red']))
    o.append(bar(0.05, 0.02, 0.035, (gx + 0.20, gy - 0.237, 0.52), M['em_amber']))
    o.append(tube((gx + 0.22, gy + 0.06, 0.44), (gx + 0.25, gy + 0.14, 0.68), 0.035, M['steeldark'], 8))
    o.append(torus(0.14, 0.035, (gx - 0.20, gy - 0.26, 0.035), M['rubber'], 'Z', 14, 6))
    o.append(torus(0.14, 0.035, (gx - 0.20, gy - 0.26, 0.08), M['rubber'], 'Z', 14, 6))
    # tool case
    o.append(box(0.34, 0.22, 0.20, (-0.86, -1.22, 0.10), M['redarmor'], rot=(0, 0, rad(14)), bevel=0.025))
    o.append(bar(0.20, 0.03, 0.03, (-0.86, -1.33, 0.145), M['steel'], rot=(0, 0, rad(14))))
    return o


# ================================================================ V3 CITY GRID helpers
def louver(face, x, y, z, w, h, n, mat_back='dark', mat_bar='steel', depth=0.05):
    """Grille panel: backing box + n horizontal slats on the given face ('-y', '+y', '-x', '+x')."""
    o = []
    if face in ('-y', '+y'):
        o.append(box(w, depth, h, (x, y, z), M[mat_back], bevel=0.01))
        s = -1 if face == '-y' else 1
        for i in range(n):
            zz = z - h / 2 + h * (i + 0.5) / n
            o.append(bar(w * 0.86, 0.022, h / n * 0.42, (x, y + s * (depth / 2 + 0.006), zz), M[mat_bar]))
    else:
        o.append(box(depth, w, h, (x, y, z), M[mat_back], bevel=0.01))
        s = -1 if face == '-x' else 1
        for i in range(n):
            zz = z - h / 2 + h * (i + 0.5) / n
            o.append(bar(0.022, w * 0.86, h / n * 0.42, (x + s * (depth / 2 + 0.006), y, zz), M[mat_bar]))
    return o


def pipe_run(points, r, mat, verts=8, joints=True):
    """Polyline of tube segments with small joint spheres at the bends."""
    o = []
    pts = [Vector(p) for p in points]
    for a, b in zip(pts, pts[1:]):
        if (b - a).length > 1e-4:
            o.append(tube(tuple(a), tuple(b), r, mat, verts))
    if joints:
        for p in pts[1:-1]:
            o.append(sphere(r * 1.14, tuple(p), mat, 6))
    return o


def bolt_ring(x, y, z, r, n, mat, verts=6, h=0.05):
    o = []
    for i in range(n):
        a = i * 2 * math.pi / n
        o.append(cyl(0.03, h, (x + math.cos(a) * r, y + math.sin(a) * r, z), mat, 'Z', verts))
    return o


# ================================================================ 17. POWER & COOLANT YARD (sector power, zone west)
def _power_chiller():
    o = []
    cx, cy = -10.8, 3.4
    o.append(box(1.72, 1.72, 0.20, (cx, cy, 0.10), M['dark'], bevel=0.035))
    o.append(box(1.56, 1.56, 0.16, (cx, cy, 0.27), M['steeldark'], bevel=0.025))
    o.append(box(1.50, 1.50, 2.70, (cx, cy, 1.68), M['graphite'], bevel=0.05, segments=2))
    # louver bays: front (-y), west (-x) and a small upper front bay
    o += louver('-y', cx - 0.10, cy - 0.755, 1.25, 1.04, 0.86, 6, mat_bar='steel')
    o += louver('-y', cx - 0.10, cy - 0.755, 2.24, 1.04, 0.46, 3, mat_bar='steeldark')
    o += louver('-x', cx - 0.755, cy + 0.05, 1.36, 1.02, 0.90, 6, mat_bar='steeldark')
    # corner armor ribs + red guide strips
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(box(0.12, 0.12, 2.70, (cx + sx * 0.745, cy + sy * 0.745, 1.68), M['steeldark'], bevel=0.02))
    for sy in (-1, 1):
        o.append(bar(0.055, 0.025, 1.55, (cx + 0.58, cy + sy * 0.775, 1.95), M['em_red']))
    o.append(bar(0.025, 0.055, 1.45, (cx - 0.775, cy - 0.52, 1.90), M['em_red']))
    # hazard chevrons along the base band
    for i in range(5):
        o.append(bar(0.17, 0.03, 0.12, (cx - 0.58 + i * 0.29, cy - 0.775, 0.62), M['hazard'], rot=(0, rad(38), 0)))
    # fan shroud + blades on top
    o.append(cyl(0.66, 0.32, (cx, cy, 3.18), M['dark'], 'Z', 18, 0.025))
    o.append(torus(0.66, 0.045, (cx, cy, 3.35), M['steel'], 'Z', 18, 5))
    o.append(cyl(0.10, 0.28, (cx, cy, 3.36), M['steel'], 'Z', 8))
    for i in range(4):
        a = i * math.pi / 2 + 0.35
        o.append(box(0.52, 0.13, 0.03, (cx + math.cos(a) * 0.31, cy + math.sin(a) * 0.31, 3.34), M['steeldark'], rot=(0, 0, a), bevel=0.0))
    # exhaust stack + cap
    o.append(cyl(0.34, 0.42, (cx, cy, 3.60), M['steeldark'], 'Z', 14, 0.02))
    o.append(cyl(0.37, 0.07, (cx, cy, 3.52), M['em_red'], 'Z', 14))
    o.append(cone(0.42, 0.22, 0.20, (cx, cy, 3.92), M['dark'], 14))
    o.append(cyl(0.16, 0.10, (cx, cy, 4.06), M['steel'], 'Z', 10))
    o.append(sphere(0.055, (cx, cy, 4.15), M['em_redhot'], 6))
    # teal status panel + feeder pipe on the south face
    o.append(box(0.34, 0.05, 0.22, (cx + 0.46, cy - 0.775, 0.95), M['dark'], bevel=0.015))
    o.append(bar(0.24, 0.02, 0.07, (cx + 0.46, cy - 0.805, 0.97), M['em_teal']))
    o += pipe_run([(cx - 0.55, cy + 0.78, 0.25), (cx - 0.55, cy + 0.78, 2.55), (cx - 0.30, cy + 0.78, 2.55)], 0.04, M['steeldark'], 8)
    o += bolt_ring(cx, cy, 0.215, 0.74, 4, M['steel'])
    return o


def _power_tank(cx, cy, r=0.46, h=1.70, z0=0.14):
    o = []
    o.append(cyl(r + 0.08, 0.12, (cx, cy, 0.06), M['dark'], 'Z', 16, 0.015))
    o.append(cyl(r, h, (cx, cy, z0 + h / 2), M['steeldark'], 'Z', 16))
    o.append(cone(r, r * 0.52, 0.22, (cx, cy, z0 + h + 0.11), M['graphite'], 16))
    for zz in (z0 + 0.24, z0 + h - 0.18):
        o.append(torus(r + 0.015, 0.03, (cx, cy, zz), M['steel'], 'Z', 16, 5))
    o.append(cyl(0.09, 0.16, (cx, cy, z0 + h + 0.30), M['steel'], 'Z', 10))
    o.append(cyl(0.035, 0.50, (cx, cy, z0 + h + 0.40), M['steeldark'], 'Z', 6))
    # red level strip (east face) + hazard base ring
    o.append(bar(0.03, 0.055, h * 0.62, (cx + r + 0.005, cy, z0 + h * 0.5), M['em_red']))
    o.append(cyl(r + 0.02, 0.07, (cx, cy, z0 + 0.08), M['hazard'], 'Z', 16))
    # ladder rails + rungs on the south face
    for dx in (-0.22, -0.02):
        o.append(box(0.045, 0.035, h * 0.62, (cx + dx, cy - r - 0.01, z0 + h * 0.5), M['steel'], bevel=0.0))
    for i in range(4):
        o.append(bar(0.22, 0.025, 0.03, (cx - 0.12, cy - r - 0.018, z0 + 0.28 + i * 0.28), M['steel']))
    return o


def _power_pump():
    o = []
    x, y = -8.55, 1.55
    o.append(box(1.15, 0.85, 0.12, (x, y, 0.06), M['dark'], bevel=0.025))
    # pump casing (axis X)
    o.append(cyl(0.25, 0.56, (x - 0.22, y, 0.42), M['steeldark'], 'X', 16, 0.02))
    for dx in (-0.50, -0.22, 0.06):
        o.append(torus(0.255, 0.028, (x + dx, y, 0.42), M['steel'], 'X', 14, 5))
    o.append(cyl(0.13, 0.22, (x - 0.62, y, 0.42), M['steel'], 'X', 10))
    o.append(cyl(0.12, 0.20, (x - 0.36, y + 0.32, 0.42), M['steel'], 'Y', 10))
    # motor block + cooling ribs + coupling
    o.append(box(0.42, 0.40, 0.40, (x + 0.28, y, 0.32), M['graphite'], bevel=0.03))
    for i in range(4):
        o.append(bar(0.03, 0.34, 0.05, (x + 0.14, y, 0.18 + i * 0.09), M['steel']))
    o.append(cyl(0.09, 0.10, (x + 0.52, y, 0.42), M['steel'], 'X', 8))
    o.append(box(0.50, 0.20, 0.08, (x - 0.16, y, 0.74), M['graphite'], bevel=0.02))
    # red status strip + gauge + hazard + bolts
    o.append(bar(0.36, 0.03, 0.06, (x + 0.28, y - 0.21, 0.56), M['em_red']))
    o.append(cyl(0.075, 0.05, (x - 0.22, y - 0.30, 0.55), M['dark'], 'Y', 10))
    o.append(bar(0.06, 0.02, 0.04, (x - 0.22, y - 0.33, 0.56), M['em_teal']))
    o.append(bar(0.44, 0.03, 0.06, (x, y - 0.435, 0.10), M['hazard']))
    for sx in (-0.48, 0.48):
        for sy in (-0.33, 0.33):
            o.append(cyl(0.03, 0.05, (x + sx, y + sy, 0.14), M['steel'], 'Z', 6))
    return o


def _power_turbine():
    o = []
    x, y = -8.65, 3.45
    o.append(box(1.50, 1.00, 0.14, (x, y, 0.07), M['dark'], bevel=0.025))
    o.append(box(0.62, 0.78, 0.46, (x + 0.52, y, 0.37), M['graphite'], bevel=0.03))
    # casing along X + rib rings + red band
    o.append(cyl(0.36, 0.92, (x - 0.10, y, 0.66), M['graphite'], 'X', 18, 0.03))
    for dx in (-0.55, -0.10, 0.35):
        o.append(torus(0.365, 0.035, (x + dx, y, 0.66), M['steel'], 'X', 16, 5))
    o.append(cyl(0.375, 0.07, (x - 0.32, y, 0.66), M['em_red'], 'X', 18))
    # inlet drum + outlet box
    o.append(cyl(0.30, 0.24, (x - 0.68, y, 0.66), M['dark'], 'X', 16))
    o.append(torus(0.30, 0.035, (x - 0.80, y, 0.66), M['steel'], 'X', 14, 5))
    o.append(box(0.36, 0.50, 0.34, (x + 0.20, y, 0.20), M['steeldark'], bevel=0.02))
    # exhaust stack + amber band + hazard strip + vent slats
    o.append(cyl(0.14, 0.62, (x + 0.50, y + 0.20, 0.92), M['steeldark'], 'Z', 12, 0.02))
    o.append(torus(0.15, 0.03, (x + 0.50, y + 0.20, 1.20), M['em_amber'], 'Z', 12, 5))
    o.append(bar(0.78, 0.03, 0.07, (x, y - 0.505, 0.12), M['hazard']))
    for i in range(3):
        o.append(bar(0.03, 0.30, 0.06, (x + 0.20 + i * 0.13, y - 0.40, 0.30), M['steel']))
    for sx in (-0.66, 0.66):
        for sy in (-0.40, 0.40):
            o.append(cyl(0.032, 0.05, (x + sx, y + sy, 0.16), M['steel'], 'Z', 6))
    return o


def _power_valves():
    o = []
    x, y = -9.8, 2.24
    o.append(box(0.86, 0.44, 0.10, (x, y, 0.05), M['dark'], bevel=0.02))
    o.append(cyl(0.10, 0.82, (x, y, 0.34), M['steeldark'], 'X', 12))
    for i in range(3):
        vx = x - 0.27 + i * 0.27
        o.append(cyl(0.145, 0.26, (vx, y - 0.02, 0.42), M['graphite'], 'Z', 12, 0.015))
        o.append(cyl(0.12, 0.06, (vx, y - 0.02, 0.56), M['steel'], 'Z', 10))
        o.append(cyl(0.025, 0.14, (vx, y - 0.02, 0.64), M['steel'], 'Z', 6))
        o.append(torus(0.115, 0.022, (vx, y - 0.02, 0.72), M['hazard'] if i == 1 else M['em_red'], 'Z', 12, 5))
        o.append(box(0.05, 0.16, 0.20, (vx, y, 0.20), M['steeldark'], bevel=0.01))
    for dx in (-0.38, 0.38):
        o.append(torus(0.11, 0.025, (x + dx, y, 0.34), M['steel'], 'X', 10, 5))
    o.append(cyl(0.055, 0.045, (x + 0.36, y - 0.11, 0.43), M['steel'], 'Y', 8))
    o.append(bar(0.05, 0.02, 0.03, (x + 0.36, y - 0.135, 0.44), M['em_teal']))
    return o


def _power_substation():
    o = []
    x, y = -6.95, 1.6
    o.append(box(1.28, 0.98, 0.16, (x, y, 0.08), M['dark'], bevel=0.03))
    o.append(box(1.14, 0.84, 1.34, (x, y, 0.83), M['graphite'], bevel=0.04, segments=2))
    o.append(box(1.22, 0.92, 0.10, (x, y, 1.54), M['dark'], bevel=0.025))
    # front (-y) double doors + handles
    for dx in (-0.28, 0.28):
        o.append(box(0.50, 0.045, 1.02, (x + dx, y - 0.425, 0.78), M['steeldark'], bevel=0.02))
        o.append(bar(0.04, 0.03, 0.22, (x + dx - (0.18 if dx < 0 else -0.18), y - 0.455, 0.80), M['steel']))
    o += louver('-y', x, y - 0.45, 1.44, 0.86, 0.34, 3, mat_bar='steel')
    o.append(bar(0.62, 0.025, 0.06, (x, y - 0.455, 1.33), M['em_red']))
    o.append(bar(0.92, 0.03, 0.08, (x, y - 0.50, 0.14), M['hazard']))
    o.append(box(0.24, 0.04, 0.14, (x - 0.36, y - 0.445, 1.18), M['dark'], bevel=0.01))
    o.append(bar(0.16, 0.02, 0.05, (x - 0.36, y - 0.47, 1.18), M['em_teal']))
    # roof insulators + bus bar + warning beacon + side louver
    for dx in (-0.34, 0.0, 0.34):
        o.append(cyl(0.085, 0.22, (x + dx, y + 0.12, 1.70), M['steeldark'], 'Z', 10, 0.015))
        for zz in (1.66, 1.74):
            o.append(torus(0.09, 0.02, (x + dx, y + 0.12, zz), M['steel'], 'Z', 10, 5))
        o.append(cyl(0.03, 0.12, (x + dx, y + 0.12, 1.86), M['steel'], 'Z', 6))
    o.append(bar(0.76, 0.05, 0.05, (x, y + 0.12, 1.93), M['steel']))
    o.append(cyl(0.07, 0.16, (x + 0.42, y - 0.28, 1.68), M['steeldark'], 'Z', 8))
    o.append(sphere(0.075, (x + 0.42, y - 0.28, 1.80), M['em_amber'], 8))
    o += louver('+x', x + 0.585, y + 0.05, 0.90, 0.62, 0.56, 4, mat_bar='steeldark')
    return o


def _power_vent():
    o = []
    x, y = -7.0, 3.5
    o.append(box(0.72, 0.72, 0.34, (x, y, 0.17), M['dark'], bevel=0.03))
    o.append(box(0.80, 0.80, 0.08, (x, y, 0.04), M['steeldark'], bevel=0.02))
    o.append(cyl(0.26, 2.30, (x, y, 1.49), M['steeldark'], 'Z', 16, 0.02))
    for zz in (0.52, 1.30, 2.10):
        o.append(torus(0.265, 0.032, (x, y, zz), M['steel'], 'Z', 14, 5))
    o.append(cyl(0.272, 0.08, (x, y, 1.72), M['em_red'], 'Z', 16))
    o.append(cone(0.38, 0.18, 0.24, (x, y, 2.76), M['dark'], 16))
    o.append(cyl(0.11, 0.14, (x, y, 2.92), M['steel'], 'Z', 10))
    o.append(sphere(0.045, (x, y, 3.01), M['em_amber'], 6))
    # base grille + feeder pipe
    o.append(bar(0.44, 0.03, 0.08, (x, y - 0.375, 0.20), M['hazard']))
    for i in range(3):
        o.append(bar(0.44, 0.03, 0.045, (x, y - 0.375, 0.31 + i * 0.09), M['steel']))
    o += pipe_run([(x + 0.36, y + 0.18, 0.22), (x + 0.36, y + 0.18, 0.95), (x + 0.26, y + 0.18, 0.95)], 0.05, M['steeldark'], 8)
    return o


def _power_control():
    o = []
    x, y = -8.55, 1.0
    o.append(box(0.60, 0.20, 0.10, (x, y, 0.05), M['dark'], bevel=0.02))
    o.append(box(0.50, 0.16, 0.92, (x, y, 0.56), M['graphite'], bevel=0.03))
    o.append(box(0.56, 0.20, 0.07, (x, y, 1.045), M['dark'], bevel=0.02))
    o.append(box(0.34, 0.03, 0.24, (x, y - 0.085, 0.86), M['dark'], bevel=0.01))
    o.append(bar(0.24, 0.02, 0.08, (x, y - 0.105, 0.88), M['em_teal']))
    o.append(bar(0.30, 0.02, 0.045, (x, y - 0.105, 0.66), M['em_red']))
    for i in range(3):
        o.append(cyl(0.026, 0.03, (x - 0.12 + i * 0.12, y - 0.10, 0.40), M['hazard'], 'Y', 6))
        o.append(bar(0.06, 0.02, 0.03, (x - 0.12 + i * 0.12, y - 0.10, 0.30), M['steel']))
    return o


def _power_ladder():
    o = []
    x, y0 = -10.3, 2.55
    for dx in (-0.20, 0.20):
        o.append(tube((x + dx, y0 - 0.05, 0.24), (x + dx, y0 - 0.05, 3.05), 0.028, M['steel'], 8))
    for i in range(7):
        o.append(bar(0.40, 0.045, 0.045, (x, y0 - 0.05, 0.42 + i * 0.40), M['steeldark']))
    for zz in (0.72, 1.72, 2.72):
        for dx in (-0.20, 0.20):
            o.append(bar(0.04, 0.14, 0.04, (x + dx, y0 - 0.10, zz), M['steeldark']))
    return o


def _power_pipe_a():
    o = []
    o += pipe_run([(-11.45, 2.75, 1.15), (-11.62, 2.75, 1.15), (-11.62, 1.42, 1.15), (-11.12, 1.42, 1.15)], 0.075, M['steeldark'], 10)
    o.append(torus(0.085, 0.03, (-11.62, 2.25, 1.15), M['steel'], 'Z', 12, 5))
    o.append(torus(0.085, 0.03, (-11.50, 1.42, 1.15), M['steel'], 'X', 12, 5))
    o.append(bar(0.06, 0.16, 0.03, (-11.62, 1.80, 1.25), M['em_amber']))
    return o


def _power_pipe_b():
    o = []
    o += pipe_run([(-9.42, 1.42, 0.95), (-8.85, 1.42, 0.95), (-8.85, 2.95, 0.95), (-8.85, 3.12, 1.15)], 0.07, M['steel'], 10)
    o.append(torus(0.08, 0.03, (-9.15, 1.42, 0.95), M['steeldark'], 'X', 12, 5))
    o.append(torus(0.08, 0.03, (-8.85, 2.20, 0.95), M['steeldark'], 'Z', 12, 5))
    o.append(bar(0.16, 0.025, 0.03, (-8.85, 2.62, 1.02), M['em_amber']))
    return o


def _power_pipe_c():
    o = []
    o += pipe_run([(-8.30, 3.70, 1.15), (-8.30, 4.15, 1.15), (-6.35, 4.15, 1.15), (-6.35, 3.55, 1.15), (-6.35, 3.55, 1.30)], 0.07, M['steeldark'], 10)
    o.append(torus(0.08, 0.03, (-7.60, 4.15, 1.15), M['steel'], 'X', 12, 5))
    o.append(torus(0.08, 0.03, (-7.00, 4.15, 1.15), M['steel'], 'X', 12, 5))
    o.append(bar(0.18, 0.03, 0.03, (-7.30, 4.15, 1.23), M['em_amber']))
    return o


def _power_tank_c():
    o = []
    x, y = -8.05, 2.48
    o.append(cyl(0.34, 0.10, (x, y, 0.05), M['dark'], 'Z', 14, 0.015))
    o.append(cyl(0.26, 1.38, (x, y, 0.79), M['steeldark'], 'Z', 14))
    o.append(cone(0.26, 0.14, 0.16, (x, y, 1.56), M['graphite'], 14))
    for zz in (0.42, 1.18):
        o.append(torus(0.27, 0.028, (x, y, zz), M['steel'], 'Z', 14, 5))
    o.append(cyl(0.06, 0.14, (x, y, 1.71), M['steel'], 'Z', 8))
    o.append(bar(0.025, 0.045, 0.72, (x + 0.268, y, 0.82), M['em_red']))
    o.append(cyl(0.27, 0.05, (x, y, 0.15), M['hazard'], 'Z', 14))
    o.append(cyl(0.06, 0.04, (x, y - 0.265, 1.05), M['steel'], 'Y', 8))
    o.append(bar(0.04, 0.02, 0.035, (x, y - 0.29, 1.06), M['em_teal']))
    return o


def _power_transformer():
    o = []
    x, y = -6.88, 2.6
    o.append(box(0.74, 0.64, 0.12, (x, y, 0.06), M['dark'], bevel=0.02))
    o.append(box(0.62, 0.52, 0.72, (x, y, 0.48), M['steeldark'], bevel=0.035))
    for sx in (-1, 1):
        for i in range(4):
            o.append(box(0.05, 0.42, 0.09, (x + sx * 0.34, y, 0.22 + i * 0.14), M['graphite'], bevel=0.01))
    for dx in (-0.18, 0.18):
        o.append(cyl(0.06, 0.20, (x + dx, y, 0.94), M['dark'], 'Z', 8, 0.012))
        o.append(torus(0.065, 0.018, (x + dx, y, 0.99), M['em_amber'], 'Z', 10, 5))
    o.append(bar(0.34, 0.03, 0.05, (x, y - 0.27, 0.70), M['em_red']))
    o.append(box(0.16, 0.03, 0.12, (x + 0.18, y - 0.27, 0.46), M['dark'], bevel=0.01))
    o.append(bar(0.10, 0.02, 0.04, (x + 0.18, y - 0.29, 0.47), M['em_teal']))
    o.append(bar(0.50, 0.03, 0.07, (x, y - 0.34, 0.11), M['hazard']))
    return o


# ================================================================ 18. COMMS SPIRE (sector comms, zone east)
def _comms_tower_base():
    o = []
    x, y = 8.6, 3.9
    o.append(box(2.20, 2.20, 0.16, (x, y, 0.08), M['dark'], bevel=0.035))
    o.append(box(2.06, 2.06, 0.74, (x, y, 0.53), M['graphite'], bevel=0.045, segments=2))
    o.append(box(2.20, 2.20, 0.10, (x, y, 0.95), M['dark'], bevel=0.03))
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(box(0.14, 0.14, 0.78, (x + sx * 1.00, y + sy * 1.00, 0.51), M['steeldark'], bevel=0.02))
    for sy in (-1, 1):
        o.append(bar(1.40, 0.03, 0.055, (x, y + sy * 1.035, 0.80), M['em_red']))
    o.append(bar(0.03, 1.40, 0.055, (x - 1.035, y, 0.80), M['em_red']))
    o.append(bar(0.03, 1.40, 0.055, (x + 1.035, y, 0.80), M['em_red']))
    # front (-y) face: louver, teal panel, hazard chevrons
    o += louver('-y', x - 0.36, y - 1.035, 0.56, 0.80, 0.44, 4, mat_bar='steel')
    o.append(box(0.34, 0.05, 0.30, (x + 0.52, y - 1.035, 0.62), M['dark'], bevel=0.015))
    o.append(bar(0.24, 0.02, 0.09, (x + 0.52, y - 1.065, 0.66), M['em_teal']))
    for i in range(4):
        o.append(bar(0.18, 0.03, 0.10, (x - 0.66 + i * 0.42, y - 1.055, 0.22), M['hazard'], rot=(0, rad(38), 0)))
    # mast socket pedestal
    o.append(cyl(0.44, 0.14, (x, y, 1.07), M['dark'], 'Z', 16, 0.025))
    o.append(torus(0.44, 0.04, (x, y, 1.15), M['steel'], 'Z', 16, 5))
    o += bolt_ring(x, y, 1.16, 0.36, 4, M['steel'])
    # equipment cabinet on the deck
    o.append(box(0.62, 0.48, 0.44, (x - 0.58, y + 0.62, 1.22), M['steeldark'], bevel=0.03))
    for i in range(3):
        o.append(bar(0.46, 0.025, 0.04, (x - 0.58, y + 0.37, 1.12 + i * 0.10), M['steel']))
    o.append(bar(0.36, 0.025, 0.04, (x - 0.58, y + 0.37, 1.40), M['em_red']))
    o += louver('+x', x + 1.035, y + 0.10, 0.74, 0.70, 0.40, 3, mat_bar='steeldark')
    return o


def _comms_mast():
    o = []
    x, y = 8.6, 3.9

    def w(z):
        return 0.42 - 0.25 * (z - 0.99) / 2.31

    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(tube((x + sx * 0.42, y + sy * 0.42, 0.99), (x + sx * 0.17, y + sy * 0.17, 3.30), 0.045, M['steeldark'], 8))
    for zz in (1.42, 2.30, 3.26):
        ww = w(zz)
        o.append(bar(2 * ww + 0.09, 0.07, 0.07, (x, y - ww, zz), M['steel']))
        o.append(bar(2 * ww + 0.09, 0.07, 0.07, (x, y + ww, zz), M['steel']))
        o.append(bar(0.07, 2 * ww + 0.09, 0.07, (x - ww, y, zz), M['steel']))
        o.append(bar(0.07, 2 * ww + 0.09, 0.07, (x + ww, y, zz), M['steel']))
    for bi, (z0, z1) in enumerate(((1.42, 2.30), (2.30, 3.26))):
        w0, w1 = w(z0), w(z1)
        for face in range(4):
            flip = (bi + face) % 2
            if face == 0:
                a = (x + (-w0 if flip else w0), y - w0, z0); b = (x + (w1 if flip else -w1), y - w1, z1)
            elif face == 1:
                a = (x + (w0 if flip else -w0), y + w0, z0); b = (x + (-w1 if flip else w1), y + w1, z1)
            elif face == 2:
                a = (x - w0, y + (-w0 if flip else w0), z0); b = (x - w1, y + (w1 if flip else -w1), z1)
            else:
                a = (x + w0, y + (w0 if flip else -w0), z0); b = (x + w1, y + (-w1 if flip else w1), z1)
            o.append(tube(a, b, 0.022, M['steel'], 6))
    o.append(box(0.56, 0.56, 0.10, (x, y, 3.32), M['dark'], bevel=0.02))
    o.append(cyl(0.17, 1.10, (x, y, 3.92), M['steeldark'], 'Z', 14))
    o.append(cyl(0.115, 1.00, (x, y, 4.97), M['steel'], 'Z', 12))
    o.append(cyl(0.08, 0.90, (x, y, 5.92), M['steel'], 'Z', 10))
    for zz, rr in ((3.60, 0.19), (4.45, 0.135), (5.45, 0.10), (6.36, 0.09)):
        o.append(torus(rr, 0.032, (x, y, zz), M['steel'], 'Z', 12, 5))
    for zz in (4.20, 5.00):
        o.append(cyl(0.19, 0.06, (x, y, zz), M['em_red'], 'Z', 14))
    o.append(box(1.10, 0.08, 0.08, (x, y, 5.18), M['steel'], bevel=0.012))
    o.append(box(0.08, 0.98, 0.08, (x, y, 4.62), M['steeldark'], bevel=0.012))
    for ay in (-0.48, 0.48):
        o.append(tube((x, y + ay, 5.20), (x, y + ay, 5.42), 0.024, M['steel'], 6))
        o.append(sphere(0.035, (x, y + ay, 5.45), M['em_red'], 6))
    for ax in (-0.46, 0.46):
        o.append(tube((x + ax, y, 4.64), (x + ax, y, 4.86), 0.024, M['steel'], 6))
        o.append(sphere(0.035, (x + ax, y, 4.89), M['em_amber'], 6))
    o += pipe_run([(x + 0.20, y + 0.14, 3.38), (x + 0.12, y + 0.10, 5.00), (x + 0.10, y + 0.08, 6.30)], 0.032, M['rubber'], 6)
    return o


def _comms_main_dish():
    o = []
    x, y = 8.45, 3.85
    c = Vector((x, y, 5.85))
    aim = Vector((-0.55, -0.70, 0.40)).normalized()
    R, depth = 0.80, 0.30
    o.append(dish(c, aim, R, depth, M['dish'], 20))
    rim_c = c + aim * (depth * 0.5)
    bpy.ops.mesh.primitive_torus_add(major_radius=R, minor_radius=0.038, major_segments=18, minor_segments=6, location=rim_c)
    rim = bpy.context.active_object
    rim.rotation_mode = 'QUATERNION'
    rim.rotation_quaternion = aim.to_track_quat('Z', 'Y')
    o.append(_finish(rim, M['steel'], 'all'))
    feed_tip = c + aim * (depth * 0.5 + 0.52)
    o.append(tube(c + aim * 0.04, feed_tip, 0.034, M['steel'], 8))
    o.append(sphere(0.06, tuple(feed_tip), M['em_red'], 8))
    side_a = aim.cross(Vector((0, 0, 1))).normalized()
    side_b = aim.cross(side_a).normalized()
    for i in range(3):
        a = i * 2 * math.pi / 3 + 0.5
        rim_pt = rim_c + (side_a * math.cos(a) + side_b * math.sin(a)) * (R * 0.96)
        o.append(tube(tuple(rim_pt), tuple(feed_tip), 0.013, M['steel'], 6))
        o.append(sphere(0.035, tuple(rim_pt), M['em_amber'] if i == 0 else M['steel'], 6))
    # rear mount bracket to the mast + counterweight pack
    back = c - aim * (depth * 0.5 + 0.06)
    o.append(tube((8.60, 3.90, 5.62), tuple(back), 0.07, M['steeldark'], 8))
    o.append(box(0.26, 0.22, 0.22, (back.x + 0.04, back.y + 0.06, back.z - 0.10), M['dark'], bevel=0.025))
    o.append(bar(0.14, 0.03, 0.05, (back.x + 0.04, back.y + 0.06 - 0.115, back.z - 0.08), M['em_teal']))
    # rim beacons
    rp = rim_c + side_a * (R * 0.98)
    o.append(sphere(0.05, tuple(rp), M['em_redhot'], 6))
    return o


def _comms_secondary_dish():
    o = []
    c = Vector((7.42, 3.62, 5.12))
    aim = Vector((-0.78, -0.45, 0.42)).normalized()
    R, depth = 0.50, 0.20
    o.append(dish(c, aim, R, depth, M['dish'], 18))
    rim_c = c + aim * (depth * 0.5)
    bpy.ops.mesh.primitive_torus_add(major_radius=R, minor_radius=0.03, major_segments=16, minor_segments=6, location=rim_c)
    rim = bpy.context.active_object
    rim.rotation_mode = 'QUATERNION'
    rim.rotation_quaternion = aim.to_track_quat('Z', 'Y')
    o.append(_finish(rim, M['steel'], 'all'))
    feed_tip = c + aim * (depth * 0.5 + 0.34)
    o.append(tube(c + aim * 0.02, feed_tip, 0.026, M['steel'], 6))
    o.append(sphere(0.045, tuple(feed_tip), M['em_amber'], 6))
    side_a = aim.cross(Vector((0, 0, 1))).normalized()
    side_b = aim.cross(side_a).normalized()
    for i in range(3):
        a = i * 2 * math.pi / 3 + 0.3
        rim_pt = rim_c + (side_a * math.cos(a) + side_b * math.sin(a)) * (R * 0.95)
        o.append(tube(tuple(rim_pt), tuple(feed_tip), 0.011, M['steel'], 6))
    back = c - aim * (depth * 0.5 + 0.03)
    o.append(tube((8.60, 3.90, 5.02), tuple(back), 0.055, M['steeldark'], 8))
    o.append(box(0.20, 0.18, 0.16, (back.x + 0.04, back.y + 0.03, back.z - 0.04), M['dark'], bevel=0.02))
    o.append(bar(0.10, 0.025, 0.04, (back.x + 0.04, back.y + 0.03 - 0.09, back.z - 0.03), M['em_red']))
    return o


def _comms_relay(side):
    o = []
    if side == 'a':
        x, y = 6.95, 5.15
    else:
        x, y = 10.95, 4.95
    w, d, h = 0.70, 0.55, 1.42
    o.append(box(w + 0.10, d + 0.10, 0.12, (x, y, 0.06), M['dark'], bevel=0.025))
    o.append(box(w, d, h, (x, y, 0.12 + h / 2), M['graphite'], bevel=0.04, segments=2))
    o.append(box(w + 0.08, d + 0.08, 0.08, (x, y, 0.12 + h + 0.04), M['dark'], bevel=0.02))
    o += louver('-y', x, y - d / 2 - 0.02, 0.84, w * 0.72, 0.52, 4, mat_bar='steeldark')
    o.append(bar(w * 0.72, 0.025, 0.06, (x, y - d / 2 - 0.03, 1.28), M['em_red']))
    o.append(box(0.24, 0.035, 0.16, (x, y - d / 2 - 0.03, 0.38), M['dark'], bevel=0.01))
    o.append(bar(0.16, 0.02, 0.05, (x, y - d / 2 - 0.055, 0.40), M['em_teal']))
    o.append(bar(w * 0.8, 0.03, 0.07, (x, y - d / 2 - 0.06, 0.17), M['hazard']))
    o.append(cyl(0.11, 0.06, (x - 0.14, y, 0.12 + h + 0.11), M['steeldark'], 'Z', 8))
    o.append(tube((x - 0.14, y, 0.12 + h + 0.12), (x - 0.14, y, 0.12 + h + 0.52), 0.022, M['steel'], 6))
    o.append(sphere(0.03, (x - 0.14, y, 0.12 + h + 0.55), M['em_amber'], 6))
    o.append(box(0.12, 0.10, 0.08, (x + 0.18, y, 0.12 + h + 0.11), M['dark'], bevel=0.012))
    o.append(bar(0.07, 0.02, 0.035, (x + 0.18, y - 0.06, 0.12 + h + 0.11), M['em_red']))
    o += pipe_run([(x - w / 2 - 0.04, y + 0.10, 0.30), (x - w / 2 - 0.04, y + 0.10, 0.12 + h - 0.10)], 0.03, M['rubber'], 6, joints=False)
    return o


def _comms_blade(which):
    o = []
    if which == 'a':
        base = Vector((8.84, 3.82, 5.15)); tip = Vector((9.30, 3.82, 6.55))
    else:
        base = Vector((8.46, 4.14, 4.70)); tip = Vector((8.46, 4.76, 5.95))
    d = (tip - base).normalized()
    o.append(tube(tuple(base - d * 0.10), tuple(tip), 0.022, M['steel'], 8))
    o.append(cyl(0.06, 0.10, tuple(base), M['steeldark'], 'Z', 8))
    o.append(sphere(0.04, tuple(tip + d * 0.03), M['em_amber'], 6))
    mid = (base + tip) / 2 + Vector((0.10 if which == 'a' else 0.0, 0.0, 0.10))
    if which == 'a':
        o.append(box(0.04, 0.26, 0.95, tuple(mid), M['dark'], rot=(0, rad(-10), 0), bevel=0.012))
        o.append(bar(0.05, 0.035, 0.22, (mid.x + 0.005, mid.y - 0.135, mid.z + 0.18), M['em_red']))
        o.append(tube((base.x - 0.05, base.y - 0.04, base.z + 0.40), (base.x + 0.34, base.y - 0.04, base.z + 0.86), 0.014, M['steel'], 6))
        o.append(sphere(0.026, (base.x + 0.345, base.y - 0.04, base.z + 0.87), M['em_red'], 6))
    else:
        o.append(box(0.26, 0.04, 0.95, tuple(mid), M['dark'], rot=(rad(10), 0, 0), bevel=0.012))
        o.append(bar(0.035, 0.05, 0.22, (mid.x, mid.y - 0.135, mid.z + 0.18), M['em_red']))
        o.append(tube((base.x - 0.03, base.y + 0.02, base.z + 0.30), (base.x - 0.03, base.y + 0.34, base.z + 0.72), 0.014, M['steel'], 6))
        o.append(sphere(0.026, (base.x - 0.03, base.y + 0.345, base.z + 0.73), M['em_red'], 6))
    return o


def _comms_beacon():
    o = []
    x, y = 8.6, 3.9
    o.append(cyl(0.16, 0.10, (x, y, 6.44), M['steeldark'], 'Z', 12))
    o.append(cyl(0.13, 0.26, (x, y, 6.62), M['dark'], 'Z', 12))
    o.append(torus(0.135, 0.03, (x, y, 6.60), M['em_red'], 'Z', 14, 5))
    o.append(torus(0.135, 0.03, (x, y, 6.74), M['em_red'], 'Z', 14, 5))
    o.append(sphere(0.085, (x, y, 6.82), M['em_redhot'], 8))
    o.append(box(0.34, 0.06, 0.06, (x, y, 6.60), M['steel'], rot=(0, 0, rad(45)), bevel=0.01))
    o.append(box(0.34, 0.06, 0.06, (x, y, 6.60), M['steel'], rot=(0, 0, rad(-45)), bevel=0.01))
    for i in range(3):
        a = i * 2 * math.pi / 3 + 0.6
        px, py = x + math.cos(a) * 0.20, y + math.sin(a) * 0.20
        o.append(tube((x + math.cos(a) * 0.11, y + math.sin(a) * 0.11, 6.50), (px, py, 6.56), 0.018, M['steel'], 6))
        o.append(sphere(0.035, (px, py, 6.58), M['em_amber'], 6))
    return o


def _comms_holo_emitter():
    o = []
    x, y = 7.35, 2.05
    tilt = (rad(38), 0, 0)
    o.append(box(0.84, 0.74, 0.16, (x, y, 0.08), M['dark'], bevel=0.03))
    o.append(box(0.56, 0.48, 0.86, (x, y, 0.59), M['graphite'], bevel=0.04, segments=2))
    o.append(box(0.34, 0.04, 0.42, (x, y - 0.26, 0.58), M['dark'], bevel=0.015))
    for i in range(3):
        o.append(bar(0.24, 0.02, 0.04, (x, y - 0.285, 0.46 + i * 0.10), M['steel']))
    o.append(bar(0.40, 0.03, 0.055, (x, y - 0.285, 0.94), M['em_red']))
    o.append(bar(0.52, 0.03, 0.06, (x, y - 0.385, 0.10), M['hazard']))
    for i in range(4):
        o.append(bar(0.05, 0.40, 0.07, (x + 0.30, y, 0.34 + i * 0.13), M['steeldark']))
    # gimbal yoke arms + trunnions + shelf
    for sx in (-1, 1):
        o.append(box(0.08, 0.16, 0.74, (x + sx * 0.36, y, 1.34), M['steeldark'], bevel=0.02))
    o.append(box(0.72, 0.22, 0.10, (x, y, 1.04), M['dark'], bevel=0.02))
    # emitter head (tilted up toward the front)
    o.append(box(0.62, 0.58, 0.30, (x, y - 0.02, 1.74), M['dark'], rot=tilt, bevel=0.04, segments=2))
    o.append(box(0.50, 0.46, 0.06, (x, y - 0.18, 1.88), M['graphite'], rot=tilt, bevel=0.02))
    o.append(bar(0.40, 0.03, 0.05, (x, y - 0.27, 1.66), M['em_teal']))
    o += pipe_run([(x + 0.30, y + 0.30, 0.10), (x + 0.30, y + 0.52, 0.10), (x + 0.55, y + 0.55, 0.10)], 0.035, M['rubber'], 6)
    return o


def _comms_holo_lens():
    o = []
    x, y = 7.35, 2.03
    tilt = (rad(38), 0, 0)
    L = Vector((x, y - 0.092, 1.858))
    o.append(box(0.54, 0.48, 0.06, tuple(L), M['graphite'], rot=tilt, bevel=0.02))
    # three projector lenses on the tilted plate (local u = +x, local v = tilted y)
    u = Vector((1, 0, 0))
    v = Vector((0, math.cos(rad(38)), math.sin(rad(38))))
    n = Vector((0, -math.sin(rad(38)), math.cos(rad(38))))
    for (du, dv, rr, mat) in ((-0.15, 0.06, 0.075, 'em_teal'), (0.15, 0.06, 0.075, 'em_teal'), (0.0, -0.10, 0.10, 'em_cool')):
        c0 = L + u * du + v * dv
        o.append(cyl(rr, 0.09, tuple(c0), M['dark'], 'Z', 12, 0.0, rot_extra=tilt))
        o.append(cyl(rr * 0.72, 0.05, tuple(c0 + n * 0.045), M[mat], 'Z', 12, 0.0, rot_extra=tilt))
        o.append(torus(rr * 0.80, 0.018, tuple(c0 + n * 0.07), M['em_red'], 'Z', 12, 5))
    # cable stub + handle
    o.append(box(0.30, 0.05, 0.08, tuple(L + v * 0.22), M['steeldark'], rot=tilt, bevel=0.012))
    o.append(sphere(0.04, tuple(L + n * 0.09 + u * 0.0 + v * (-0.20)), M['em_redhot'], 6))
    return o


def _comms_ladder():
    o = []
    x, y = 9.28, 2.755
    for dx in (-0.13, 0.13):
        o.append(tube((x + dx, y, 0.06), (x + dx, y, 1.02), 0.024, M['steel'], 8))
    for i in range(5):
        o.append(bar(0.26, 0.04, 0.04, (x, y, 0.16 + i * 0.19), M['steeldark']))
    for zz in (0.45, 0.86):
        o.append(bar(0.04, 0.10, 0.04, (x - 0.13, y + 0.045, zz), M['steeldark']))
        o.append(bar(0.04, 0.10, 0.04, (x + 0.13, y + 0.045, zz), M['steeldark']))
    return o


# ================================================================ 19. FAB & DEPOT (sector fab, zone west)
def _fab_hall():
    o = []
    x, y = -10.5, -3.9
    o.append(box(3.16, 3.16, 0.20, (x, y, 0.10), M['dark'], bevel=0.035))
    o.append(box(3.00, 3.00, 2.72, (x, y, 1.56), M['graphite'], bevel=0.05, segments=2))
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(box(0.16, 0.16, 2.76, (x + sx * 1.46, y + sy * 1.46, 1.56), M['steeldark'], bevel=0.025))
    for zz in (1.02, 2.38):
        o.append(box(3.06, 3.06, 0.10, (x, y, zz), M['dark'], bevel=0.025))
    # south / front face: big roll-up door, frame, red strip
    fy = y - 1.50
    o.append(box(1.30, 0.08, 1.75, (x - 0.20, fy - 0.02, 1.06), M['dark'], bevel=0.03))
    for i in range(6):
        o.append(box(1.16, 0.04, 0.11, (x - 0.20, fy - 0.07, 0.30 + i * 0.27), M['steeldark'], bevel=0.012))
    for dx in (-0.72, 0.72):
        o.append(box(0.10, 0.07, 1.86, (x - 0.20 + dx, fy - 0.03, 1.06), M['steel'], bevel=0.015))
    o.append(box(1.62, 0.08, 0.12, (x - 0.20, fy - 0.03, 2.02), M['dark'], bevel=0.02))
    o.append(bar(1.20, 0.03, 0.07, (x - 0.20, fy - 0.08, 2.13), M['em_red']))
    o += louver('-y', x - 1.02, fy - 0.04, 1.30, 0.62, 0.72, 4, mat_bar='steel')
    for i in range(4):
        o.append(bar(0.19, 0.03, 0.12, (x + 0.52 + i * 0.26, fy - 0.06, 0.34), M['hazard'], rot=(0, rad(38), 0)))
    o.append(box(0.26, 0.05, 0.18, (x + 1.10, fy - 0.04, 1.45), M['dark'], bevel=0.012))
    o.append(bar(0.18, 0.02, 0.06, (x + 1.10, fy - 0.07, 1.46), M['em_teal']))
    # east face (x = -9.0): loading door, louver, trims, pipes
    ex = x + 1.50
    o.append(box(0.08, 1.10, 1.60, (ex + 0.02, -3.25, 1.25), M['dark'], bevel=0.025))
    for i in range(5):
        o.append(bar(0.04, 0.96, 0.11, (ex + 0.07, -3.25, 0.62 + i * 0.30), M['steeldark']))
    o.append(bar(0.03, 0.10, 1.60, (ex + 0.055, -2.62, 1.40), M['em_red']))
    o.append(bar(0.03, 0.10, 1.60, (ex + 0.055, -3.88, 1.40), M['em_red']))
    o += louver('+x', ex + 0.04, -4.55, 0.62, 0.74, 0.60, 4, mat_bar='steeldark')
    o.append(box(0.07, 0.22, 1.70, (ex + 0.035, -2.62, 1.45), M['steeldark'], bevel=0.015))
    o.append(tube((ex + 0.08, -4.25, 0.20), (ex + 0.08, -4.25, 2.70), 0.05, M['steeldark'], 8))
    o.append(tube((ex + 0.08, -4.25, 2.70), (ex + 0.08, -4.80, 2.70), 0.05, M['steeldark'], 8))
    # rear (+y) service panel + small vent
    o += louver('+y', x, y + 1.52, 1.35, 0.90, 0.62, 4, mat_bar='steeldark')
    o.append(bar(0.70, 0.03, 0.07, (x, y + 1.55, 1.82), M['em_red']))
    return o


def _fab_roof():
    o = []
    x, y = -10.5, -3.9
    o.append(box(3.24, 3.24, 0.14, (x, y, 2.99), M['dark'], bevel=0.04, segments=2))
    o.append(box(2.96, 2.96, 0.10, (x, y, 3.09), M['graphite'], bevel=0.03))
    for sx in (-1, 1):
        o.append(box(0.10, 2.70, 0.16, (x + sx * 1.56, y, 3.20), M['steeldark'], bevel=0.02))
    for sy in (-1, 1):
        o.append(box(2.70, 0.10, 0.16, (x, y + sy * 1.56, 3.20), M['steeldark'], bevel=0.02))
    for dx in (-0.72, 0.0, 0.72):
        o.append(box(0.42, 1.60, 0.07, (x + dx, y + 0.22, 3.18), M['glass'], rot=(rad(4), 0, 0), bevel=0.015))
        o.append(bar(0.30, 1.36, 0.025, (x + dx, y + 0.22, 3.225), M['em_cool'], rot=(rad(4), 0, 0)))
        o.append(box(0.50, 0.06, 0.05, (x + dx, y + 1.04, 3.19), M['steeldark'], bevel=0.01))
        o.append(box(0.50, 0.06, 0.05, (x + dx, y - 0.60, 3.19), M['dark'], bevel=0.01))
    o.append(box(2.60, 0.14, 0.14, (x, y - 1.36, 3.24), M['dark'], bevel=0.025))
    o.append(bar(2.10, 0.025, 0.05, (x, y - 1.445, 3.24), M['em_red']))
    o.append(box(0.54, 0.44, 0.20, (x + 0.92, y + 1.14, 3.26), M['steeldark'], bevel=0.025))
    o.append(box(0.44, 0.36, 0.14, (x - 0.86, y + 1.10, 3.22), M['dark'], bevel=0.02))
    for i in range(3):
        o.append(bar(0.44, 0.03, 0.04, (x + 0.92, y + 0.905, 3.22 + i * 0.045), M['steel']))
    o.append(sphere(0.05, (x - 1.34, y - 1.34, 3.30), M['em_amber'], 6))
    o.append(sphere(0.05, (x + 1.34, y + 1.34, 3.30), M['em_red'], 6))
    return o


def _fab_loading_bay():
    o = []
    x, y = -8.625, -3.25
    o.append(box(0.75, 1.52, 0.42, (x, y, 0.21), M['graphite'], bevel=0.035, segments=2))
    o.append(box(0.79, 1.56, 0.07, (x, y, 0.445), M['steel'], bevel=0.02))
    o.append(bar(0.08, 1.34, 0.05, (x + 0.36, y, 0.47), M['hazard']))
    for sy in (-0.58, 0.58):
        o.append(box(0.12, 0.16, 0.26, (x + 0.34, y + sy, 0.30), M['rubber'], bevel=0.015))
    # dock frame posts (sit on the deck) + lintel + red strip
    for sy in (-0.74, 0.74):
        o.append(box(0.10, 0.12, 1.54, (x - 0.34, y + sy, 1.25), M['dark'], bevel=0.02))
    o.append(box(0.12, 1.60, 0.12, (x - 0.34, y, 2.08), M['dark'], bevel=0.02))
    o.append(bar(0.03, 1.20, 0.06, (x - 0.265, y, 2.13), M['em_red']))
    for i in range(5):
        o.append(bar(0.05, 1.22, 0.14, (x - 0.30, y, 0.62 + i * 0.21), M['steeldark']))
    # teal scanner post on the dock corner
    o.append(box(0.14, 0.14, 0.70, (x + 0.22, y - 0.66, 0.80), M['steeldark'], bevel=0.02))
    o.append(bar(0.10, 0.10, 0.05, (x + 0.22, y - 0.66, 1.17), M['em_teal']))
    o.append(bar(0.20, 0.03, 0.06, (x - 0.30, y - 0.72, 0.14), M['hazard']))
    return o


def _fab_steps():
    o = []
    x = -8.62
    for (yy, top, dep) in ((-2.42, 0.34, 0.20), (-2.27, 0.23, 0.18), (-2.12, 0.12, 0.18)):
        o.append(box(0.64, dep, top, (x, yy, top / 2), M['steeldark'], bevel=0.02))
        o.append(bar(0.60, 0.03, 0.035, (x, yy - dep / 2 + 0.02, top + 0.005), M['hazard']))
    for dx in (-0.34, 0.34):
        o.append(box(0.06, 0.62, 0.10, (x + dx, -2.26, 0.05), M['dark'], bevel=0.015))
    return o


def _fab_conveyor_frame():
    o = []
    y = -3.25
    x0, x1 = -8.25, -6.55
    xc = (x0 + x1) / 2
    L = x1 - x0
    for sy in (-1, 1):
        o.append(box(L, 0.07, 0.13, (xc, y + sy * 0.28, 0.76), M['steel'], bevel=0.015))
        for lx in (x0 + 0.14, xc, x1 - 0.14):
            o.append(box(0.07, 0.07, 0.70, (lx, y + sy * 0.28, 0.35), M['steeldark'], bevel=0.012))
            o.append(box(0.16, 0.16, 0.05, (lx, y + sy * 0.28, 0.025), M['dark'], bevel=0.01))
        o.append(bar(L - 0.10, 0.03, 0.07, (xc, y + sy * 0.33, 0.84), M['hazard']))
    for lx in (x0 + 0.03, x1 - 0.03):
        o.append(box(0.06, 0.64, 0.78, (lx, y, 0.42), M['dark'], bevel=0.02))
    for lx in (x0 + 0.55, x1 - 0.55):
        o.append(tube((lx, y - 0.28, 0.10), (lx, y + 0.28, 0.66), 0.022, M['steeldark'], 6))
    o.append(box(0.34, 0.30, 0.26, (x1 - 0.28, y, 0.52), M['graphite'], bevel=0.03))
    for i in range(3):
        o.append(bar(0.03, 0.24, 0.05, (x1 - 0.38 + i * 0.09, y, 0.66), M['steel']))
    o.append(bar(0.22, 0.03, 0.05, (x1 - 0.28, y - 0.16, 0.56), M['em_red']))
    return o


def _fab_conveyor_belt():
    o = []
    y = -3.25
    xc = -7.4
    o.append(box(1.58, 0.48, 0.05, (xc, y, 0.845), M['rubber'], bevel=0.015))
    for i in range(5):
        rx = -8.02 + i * 0.31
        o.append(cyl(0.062, 0.52, (rx, y, 0.875), M['steel'], 'Y', 10))
        o.append(cyl(0.028, 0.56, (rx, y, 0.875), M['steeldark'], 'Y', 8))
    for sy in (-1, 1):
        o.append(bar(1.50, 0.035, 0.055, (xc, y + sy * 0.235, 0.88), M['em_amber']))
    o.append(box(0.34, 0.34, 0.30, (-7.72, y, 1.03), M['steeldark'], rot=(0, 0, rad(6)), bevel=0.025))
    o.append(box(0.36, 0.36, 0.04, (-7.72, y, 1.19), M['graphite'], rot=(0, 0, rad(6)), bevel=0.012))
    o.append(bar(0.05, 0.36, 0.31, (-7.72, y, 1.03), M['redarmor'], rot=(0, 0, rad(6))))
    o.append(bar(0.16, 0.025, 0.06, (-7.72, y - 0.185, 1.10), M['hazard'], rot=(0, 0, rad(6))))
    # sensor arch at the east end
    for sy in (-1, 1):
        o.append(box(0.05, 0.05, 0.34, (-6.72, y + sy * 0.26, 1.03), M['steeldark'], bevel=0.01))
    o.append(box(0.07, 0.62, 0.06, (-6.72, y, 1.22), M['dark'], bevel=0.012))
    o.append(bar(0.03, 0.46, 0.03, (-6.72, y, 1.185), M['em_red']))
    return o


def _fab_press_frame():
    o = []
    x, y = -7.5, -5.2
    o.append(box(1.30, 1.00, 0.24, (x, y, 0.12), M['dark'], bevel=0.035))
    o.append(box(1.06, 0.76, 0.10, (x, y, 0.29), M['steel'], bevel=0.02))
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(box(0.14, 0.14, 2.02, (x + sx * 0.50, y + sy * 0.36, 1.33), M['steeldark'], bevel=0.025))
    o.append(box(1.30, 1.00, 0.40, (x, y, 2.54), M['graphite'], bevel=0.045, segments=2))
    o.append(box(1.10, 0.80, 0.08, (x, y, 2.78), M['dark'], bevel=0.025))
    o.append(bar(0.86, 0.03, 0.08, (x, y - 0.51, 2.54), M['em_red']))
    o.append(bar(0.60, 0.03, 0.06, (x, y + 0.51, 2.54), M['em_red']))
    for i in range(3):
        o.append(bar(0.16, 0.03, 0.10, (x - 0.42 + i * 0.24, y - 0.51, 0.14), M['hazard'], rot=(0, rad(38), 0)))
    # flywheel on the rear (+y) + hub
    o.append(cyl(0.27, 0.12, (x, y + 0.62, 2.50), M['graphite'], 'Y', 16, 0.02))
    o.append(torus(0.27, 0.035, (x, y + 0.665, 2.50), M['steel'], 'Y', 14, 5))
    o.append(cyl(0.09, 0.20, (x, y + 0.58, 2.50), M['steel'], 'Y', 8))
    # side guide bars + gauge cluster
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(tube((x + sx * 0.66, y + sy * 0.42, 0.26), (x + sx * 0.66, y + sy * 0.42, 2.30), 0.03, M['steel'], 6))
    o.append(box(0.22, 0.06, 0.32, (x + 0.44, y - 0.55, 1.45), M['dark'], bevel=0.015))
    o.append(bar(0.14, 0.02, 0.05, (x + 0.44, y - 0.585, 1.52), M['em_teal']))
    o.append(bar(0.14, 0.02, 0.05, (x + 0.44, y - 0.585, 1.40), M['em_amber']))
    return o


def _fab_press_ram():
    o = []
    x, y = -7.5, -5.2
    o.append(box(0.80, 0.62, 0.34, (x, y, 1.66), M['graphite'], bevel=0.035, segments=2))
    o.append(box(0.84, 0.66, 0.08, (x, y, 1.85), M['steeldark'], bevel=0.02))
    o.append(box(0.60, 0.44, 0.12, (x, y, 1.43), M['dark'], bevel=0.02))
    o.append(bar(0.62, 0.03, 0.07, (x, y - 0.325, 1.70), M['em_red']))
    for dx in (-0.30, 0.30):
        o.append(bar(0.12, 0.03, 0.26, (x + dx, y - 0.325, 1.66), M['hazard']))
    o.append(cyl(0.10, 0.46, (x, y, 2.10), M['steel'], 'Z', 12))
    o.append(torus(0.105, 0.028, (x, y, 1.92), M['steeldark'], 'Z', 12, 5))
    for sx in (-1, 1):
        o.append(cyl(0.035, 0.70, (x + sx * 0.28, y + 0.20, 1.86), M['steel'], 'Z', 8))
    return o


def _fab_weld_arm():
    o = []
    x, y = -8.45, -4.35
    o.append(box(0.46, 0.46, 0.14, (x, y, 0.07), M['dark'], bevel=0.025))
    o.append(box(0.26, 0.26, 0.56, (x, y, 0.42), M['graphite'], bevel=0.03))
    o.append(bar(0.30, 0.03, 0.06, (x, y - 0.14, 0.10), M['hazard']))
    o.append(cyl(0.14, 0.24, (x, y, 0.78), M['steeldark'], 'Y', 12, 0.02))
    o.append(torus(0.145, 0.03, (x, y - 0.08, 0.78), M['em_red'], 'Y', 12, 5))
    o.append(tube((x, y, 0.86), (x + 0.52, y - 0.42, 1.30), 0.065, M['steeldark'], 8))
    o.append(sphere(0.095, (x + 0.52, y - 0.42, 1.30), M['graphite'], 8))
    o.append(torus(0.10, 0.025, (x + 0.52, y - 0.46, 1.30), M['em_amber'], 'Y', 12, 5))
    o.append(tube((x + 0.52, y - 0.42, 1.30), (x + 0.86, y - 0.72, 1.52), 0.05, M['steel'], 8))
    o.append(cyl(0.075, 0.14, (x + 0.90, y - 0.75, 1.50), M['steeldark'], 'Y', 10))
    o.append(cone(0.075, 0.03, 0.18, (x + 0.92, y - 0.78, 1.38), M['steel'], 10))
    o.append(sphere(0.045, (x + 0.93, y - 0.79, 1.27), M['em_redhot'], 6))
    o += pipe_run([(x - 0.10, y + 0.02, 0.62), (x + 0.24, y - 0.20, 1.06), (x + 0.50, y - 0.40, 1.22)], 0.022, M['rubber'], 6)
    return o


def _fab_hopper():
    o = []
    x, y = -8.6, -5.78
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(tube((x + sx * 0.28, y + sy * 0.28, 0.02), (x + sx * 0.28, y + sy * 0.28, 0.92), 0.035, M['steeldark'], 8))
            o.append(box(0.12, 0.12, 0.04, (x + sx * 0.28, y + sy * 0.28, 0.02), M['dark'], bevel=0.01))
    for sy in (-1, 1):
        o.append(bar(0.56, 0.05, 0.05, (x, y + sy * 0.28, 0.52), M['steel']))
    for sx in (-1, 1):
        o.append(bar(0.05, 0.56, 0.05, (x + sx * 0.28, y, 0.52), M['steel']))
    # bin frustum (narrow bottom -> wide top) + rim + collar
    o.append(cone(0.16, 0.38, 0.74, (x, y, 1.28), M['graphite'], 16, 0.02))
    o.append(cyl(0.41, 0.07, (x, y, 1.68), M['dark'], 'Z', 16))
    o.append(torus(0.41, 0.032, (x, y, 1.71), M['steel'], 'Z', 16, 5))
    o.append(bar(0.20, 0.03, 0.10, (x, y - 0.33, 1.25), M['hazard'], rot=(rad(-20), 0, 0)))
    o.append(bar(0.035, 0.05, 0.52, (x + 0.20, y - 0.24, 1.32), M['em_red'], rot=(rad(-22), 0, rad(18))))
    # discharge chute + gate toward the press
    o += pipe_run([(x + 0.02, y + 0.02, 0.93), (x + 0.22, y + 0.16, 0.80), (x + 0.36, y + 0.26, 0.66)], 0.09, M['steeldark'], 10)
    o.append(box(0.18, 0.14, 0.10, (x + 0.20, y + 0.14, 0.84), M['dark'], bevel=0.02))
    o.append(bar(0.08, 0.10, 0.035, (x + 0.20, y + 0.065, 0.85), M['em_amber']))
    # rungs on the west leg pair
    for i in range(4):
        o.append(bar(0.04, 0.56, 0.035, (x - 0.28, y, 0.16 + i * 0.20), M['steel']))
    return o


def _fab_rack_a():
    o = []
    x, y = -6.88, -2.3
    w, d, h = 0.86, 0.56, 1.92
    t = 0.055
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(box(t, t, h, (x + sx * (w / 2 - t / 2), y + sy * (d / 2 - t / 2), h / 2), M['steeldark'], bevel=0.012))
    zs = (0.30, 0.78, 1.26, 1.72)
    for zz in zs:
        o.append(box(w, d, 0.045, (x, y, zz), M['steel'], bevel=0.012))
    for k in (-1, 1):
        o.append(tube((x + k * (w / 2 - 0.03), y + d / 2 - 0.03, 0.06), (x - k * (w / 2 - 0.03), y + d / 2 - 0.03, h - 0.06), 0.018, M['steeldark'], 6))
    # bins
    o.append(box(0.66, 0.40, 0.34, (x, y, 0.30 + 0.0225 + 0.17), M['steeldark'], bevel=0.025))
    for dx, mat in ((-0.20, 'graphite'), (0.20, 'redarmor')):
        o.append(box(0.32, 0.40, 0.30, (x + dx, y, 0.78 + 0.0225 + 0.15), M[mat], bevel=0.025))
    o.append(box(0.50, 0.40, 0.28, (x - 0.08, y, 1.26 + 0.0225 + 0.14), M['steeldark'], bevel=0.025))
    o.append(box(0.34, 0.40, 0.24, (x + 0.20, y, 1.26 + 0.0225 + 0.12), M['dark'], bevel=0.02))
    o.append(box(0.64, 0.40, 0.20, (x, y, 1.72 + 0.0225 + 0.10), M['graphite'], bevel=0.02))
    # tags + hazard base
    o.append(bar(0.34, 0.025, 0.055, (x, y - 0.205, 0.50), M['hazard']))
    o.append(bar(0.10, 0.025, 0.07, (x + 0.18, y - 0.205, 0.98), M['em_red']))
    o.append(bar(0.10, 0.025, 0.05, (x - 0.20, y - 0.205, 1.42), M['em_teal']))
    o.append(bar(0.70, 0.03, 0.06, (x, y - 0.25, 0.10), M['hazard']))
    return o


def _fab_rack_b():
    o = []
    x, y = -11.3, -5.85
    w, d, h = 1.20, 0.50, 1.98
    t = 0.055
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(box(t, t, h, (x + sx * (w / 2 - t / 2), y + sy * (d / 2 - t / 2), h / 2), M['steeldark'], bevel=0.012))
    zs = (0.32, 0.84, 1.36, 1.84)
    for zz in zs:
        o.append(box(w, d, 0.045, (x, y, zz), M['steel'], bevel=0.012))
    for k in (-1, 1):
        o.append(tube((x + k * (w / 2 - 0.03), y + d / 2 - 0.03, 0.06), (x - k * (w / 2 - 0.03), y + d / 2 - 0.03, h - 0.06), 0.018, M['steeldark'], 6))
    mats = ('steeldark', 'graphite', 'redarmor')
    for si, zz in enumerate(zs):
        for ci, dx in enumerate((-0.38, 0.0, 0.38)):
            bh = 0.30 if si < 3 else 0.20
            o.append(box(0.34, 0.36, bh, (x + dx, y, zz + 0.0225 + bh / 2), M[mats[(si + ci) % 3]], bevel=0.02))
    o.append(bar(0.90, 0.03, 0.06, (x, y - 0.225, 0.12), M['hazard']))
    for dx, mat in ((-0.38, M['em_amber']), (0.0, M['em_red']), (0.38, M['em_teal'])):
        o.append(bar(0.12, 0.025, 0.045, (x + dx, y - 0.20, 1.62), mat))
    return o


def _fab_pallet():
    o = []
    x, y = -10.15, -5.85
    for dx in (-0.28, 0.0, 0.28):
        o.append(box(0.09, 0.56, 0.07, (x + dx, y, 0.035), M['steeldark'], bevel=0.012))
    for dy in (-0.24, -0.08, 0.08, 0.24):
        o.append(box(0.74, 0.08, 0.035, (x, y + dy, 0.088), M['graphite'], bevel=0.0))
    o.append(box(0.44, 0.44, 0.42, (x - 0.12, y - 0.01, 0.32), M['steeldark'], rot=(0, 0, rad(8)), bevel=0.03))
    o.append(box(0.46, 0.46, 0.04, (x - 0.12, y - 0.01, 0.53), M['dark'], rot=(0, 0, rad(8)), bevel=0.012))
    o.append(box(0.09, 0.44, 0.43, (x - 0.12, y - 0.01, 0.32), M['redarmor'], rot=(0, 0, rad(8)), bevel=0.0))
    o.append(box(0.34, 0.34, 0.30, (x + 0.22, y - 0.02, 0.26), M['graphite'], rot=(0, 0, rad(-12)), bevel=0.025))
    o.append(box(0.26, 0.24, 0.22, (x - 0.02, y + 0.02, 0.66), M['steeldark'], rot=(0, 0, rad(18)), bevel=0.02))
    o.append(bar(0.14, 0.025, 0.06, (x + 0.22, y - 0.195, 0.28), M['hazard'], rot=(0, 0, rad(-12))))
    return o


def _fab_crates():
    o = []
    x, y = -6.9, -6.02
    o.append(box(0.60, 0.50, 0.08, (x, y, 0.04), M['dark'], bevel=0.015))
    o.append(box(0.56, 0.46, 0.52, (x, y, 0.34), M['steeldark'], rot=(0, 0, rad(4)), bevel=0.03))
    o.append(box(0.58, 0.48, 0.05, (x, y, 0.62), M['dark'], rot=(0, 0, rad(4)), bevel=0.015))
    o.append(bar(0.09, 0.48, 0.53, (x, y, 0.34), M['redarmor'], rot=(0, 0, rad(4))))
    o.append(box(0.36, 0.34, 0.34, (x + 0.04, y - 0.02, 0.815), M['graphite'], rot=(0, 0, rad(18)), bevel=0.025))
    o.append(box(0.38, 0.36, 0.04, (x + 0.04, y - 0.02, 1.0), M['dark'], rot=(0, 0, rad(18)), bevel=0.012))
    o.append(bar(0.22, 0.025, 0.10, (x, y - 0.245, 0.34), M['hazard'], rot=(0, 0, rad(4))))
    o.append(bar(0.14, 0.025, 0.05, (x + 0.04, y - 0.20, 0.82), M['em_amber'], rot=(0, 0, rad(18))))
    return o


def _fab_crane_mast():
    o = []
    x, y = -6.75, -3.95
    o.append(box(0.56, 0.56, 0.12, (x, y, 0.06), M['dark'], bevel=0.025))
    o.append(box(0.44, 0.44, 0.10, (x, y, 0.17), M['steeldark'], bevel=0.02))
    o.append(box(0.24, 0.24, 3.86, (x, y, 2.12), M['steeldark'], bevel=0.03))
    for zz in (0.80, 1.60, 2.40, 3.20, 3.92):
        o.append(box(0.30, 0.30, 0.09, (x, y, zz), M['steel'], bevel=0.015))
    for i in range(8):
        o.append(bar(0.20, 0.035, 0.035, (x, y - 0.145, 0.42 + i * 0.42), M['steel']))
    for dx in (-0.11, 0.11):
        o.append(tube((x + dx, y - 0.14, 0.15), (x + dx, y - 0.14, 3.95), 0.02, M['steel'], 6))
    o.append(bar(0.03, 0.04, 2.60, (x + 0.14, y - 0.10, 2.20), M['em_red']))
    o.append(bar(0.42, 0.03, 0.08, (x, y - 0.295, 0.12), M['hazard']))
    o.append(box(0.14, 0.12, 0.10, (x - 0.18, y + 0.10, 1.30), M['dark'], bevel=0.012))
    o.append(sphere(0.045, (x - 0.18, y + 0.10, 1.39), M['em_amber'], 6))
    return o


def _fab_crane_jib():
    o = []
    x, y = -6.75, -3.95
    o.append(cyl(0.22, 0.16, (x, y, 4.14), M['dark'], 'Z', 14, 0.02))
    o.append(torus(0.22, 0.035, (x, y, 4.22), M['steel'], 'Z', 14, 5))
    o.append(box(1.95, 0.18, 0.18, (x - 0.92, y, 4.36), M['steeldark'], bevel=0.025))
    o.append(bar(1.70, 0.03, 0.05, (x - 0.92, y - 0.10, 4.44), M['hazard']))
    o.append(box(0.28, 0.34, 0.30, (x + 0.26, y, 4.34), M['graphite'], bevel=0.03))
    o.append(bar(0.22, 0.03, 0.06, (x + 0.26, y - 0.18, 4.38), M['em_amber']))
    o.append(box(0.10, 0.10, 0.62, (x + 0.12, y, 4.54), M['steeldark'], bevel=0.02))
    o.append(tube((x + 0.12, y, 4.84), (x - 1.40, y, 4.46), 0.03, M['steel'], 6))
    o.append(box(0.24, 0.24, 0.14, (x - 1.34, y, 4.36), M['dark'], bevel=0.02))
    o.append(bar(0.18, 0.03, 0.05, (x - 1.34, y - 0.13, 4.36), M['em_red']))
    o.append(tube((x - 1.34, y, 4.30), (x - 1.34, y, 3.18), 0.022, M['rubber'], 6))
    o.append(box(0.22, 0.18, 0.20, (x - 1.34, y, 3.08), M['steel'], bevel=0.025))
    o.append(bar(0.12, 0.03, 0.06, (x - 1.34, y - 0.10, 3.08), M['hazard']))
    o.append(torus(0.10, 0.028, (x - 1.34, y, 2.94), M['steeldark'], 'Y', 12, 5))
    o.append(sphere(0.05, (x - 1.90, y, 4.47), M['em_red'], 6))
    return o


def _fab_control_console():
    o = []
    x, y = -7.85, -2.12
    tilt = (rad(24), 0, 0)
    o.append(box(0.66, 0.44, 0.08, (x, y, 0.04), M['dark'], bevel=0.02))
    o.append(box(0.46, 0.30, 0.82, (x, y, 0.49), M['graphite'], bevel=0.03))
    o.append(box(0.62, 0.42, 0.10, (x, y - 0.03, 0.96), M['steeldark'], rot=tilt, bevel=0.025))
    o.append(box(0.46, 0.30, 0.03, (x, y - 0.055, 1.005), M['dark'], rot=tilt, bevel=0.012))
    o.append(bar(0.34, 0.012, 0.14, (x, y - 0.075, 1.022), M['em_teal'], rot=tilt))
    for i in range(3):
        o.append(bar(0.09, 0.05, 0.03, (x - 0.14 + i * 0.14, y - 0.20, 0.925), M['em_red'] if i == 2 else M['steel'], rot=tilt))
    o.append(bar(0.34, 0.03, 0.06, (x, y - 0.17, 0.60), M['em_red']))
    o.append(bar(0.52, 0.03, 0.07, (x, y - 0.275, 0.085), M['hazard']))
    o.append(tube((x + 0.26, y + 0.08, 0.12), (x + 0.26, y + 0.08, 0.80), 0.028, M['rubber'], 6))
    return o


def _fab_sign():
    o = []
    x, y = -10.5, -5.36
    z0 = 3.06
    for dx in (-0.56, 0.56):
        o.append(box(0.10, 0.12, 0.58, (x + dx, y + 0.06, z0 + 0.29), M['steeldark'], bevel=0.02))
        o.append(box(0.20, 0.20, 0.05, (x + dx, y + 0.06, z0 + 0.025), M['dark'], bevel=0.012))
    o.append(box(1.62, 0.14, 0.60, (x, y, z0 + 0.62), M['dark'], bevel=0.035, segments=2))
    o.append(box(1.50, 0.05, 0.48, (x, y - 0.09, z0 + 0.62), M['graphite'], bevel=0.02))
    for i in range(3):
        o.append(bar(0.30, 0.025, 0.11, (x - 0.44 + i * 0.44, y - 0.13, z0 + 0.62), M['em_red']))
    o.append(bar(1.20, 0.025, 0.04, (x, y - 0.12, z0 + 0.85), M['em_amber']))
    o.append(box(0.14, 0.14, 0.10, (x + 0.66, y, z0 + 1.0), M['dark'], bevel=0.015))
    o.append(sphere(0.065, (x + 0.66, y, z0 + 1.08), M['em_redhot'], 8))
    return o


# ================================================================ 20. GATE & DRONE DOCK (sector gate, zone east/plaza)
def _gate_drone_pad():
    o = []
    x, y = 7.2, -4.95
    o.append(box(2.04, 2.04, 0.10, (x, y, 0.05), M['dark'], bevel=0.03))
    o.append(box(1.72, 1.72, 0.035, (x, y, 0.105), M['basalt'], bevel=0.02))
    o.append(torus(0.72, 0.045, (x, y, 0.128), M['steel'], 'Z', 20, 5))
    o.append(torus(0.48, 0.035, (x, y, 0.128), M['em_teal'], 'Z', 18, 5))
    o.append(torus(0.22, 0.03, (x, y, 0.128), M['em_red'], 'Z', 14, 5))
    o.append(cyl(0.10, 0.03, (x, y, 0.125), M['steel'], 'Z', 12))
    o.append(bar(0.44, 0.055, 0.018, (x, y, 0.128), M['em_red']))
    o.append(bar(0.44, 0.055, 0.018, (x, y, 0.130), M['em_red'], rot=(0, 0, math.pi / 2)))
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(bar(0.26, 0.035, 0.06, (x + sx * 0.92, y + sy * 0.92, 0.11), M['hazard'], rot=(0, 0, rad(45 * sx * sy))))
            o.append(bar(0.16, 0.16, 0.03, (x + sx * 0.86, y + sy * 0.86, 0.108), M['steel']))
            o.append(sphere(0.045, (x + sx * 0.80, y + sy * 0.80, 0.15), M['em_amber'], 6))
    for sx in (-1, 1):
        o.append(bar(0.05, 0.22, 0.03, (x + sx * 0.80, y, 0.13), M['em_red']))
        o.append(bar(0.22, 0.05, 0.03, (x, y + sx * 0.80, 0.13), M['em_red']))
    o.append(box(0.22, 0.16, 0.05, (x - 0.86, y + 0.52, 0.125), M['steeldark'], bevel=0.012))
    return o


def _gate_dock_clamps():
    o = []
    x, y = 7.2, -4.95
    for sx in (-1, 1):
        for sy in (-1, 1):
            cx, cy = x + sx * 0.72, y + sy * 0.72
            rot = (0, 0, rad(sx * sy * 45))
            o.append(box(0.24, 0.24, 0.12, (cx, cy, 0.185), M['dark'], bevel=0.02))
            o.append(cyl(0.085, 0.14, (cx, cy, 0.29), M['steeldark'], 'Z', 10, 0.015))
            o.append(box(0.30, 0.11, 0.10, (cx - sx * 0.13, cy - sy * 0.13, 0.37), M['steel'], rot=rot, bevel=0.02))
            o.append(bar(0.20, 0.035, 0.045, (cx - sx * 0.20, cy - sy * 0.20, 0.41), M['em_red'], rot=rot))
            o.append(bar(0.18, 0.16, 0.03, (cx, cy, 0.255), M['hazard']))
            o.append(sphere(0.03, (cx - sx * 0.26, cy - sy * 0.26, 0.44), M['em_amber'], 6))
    return o


def _gate_cargo_pod(which):
    o = []
    if which == 'a':
        x, y, h = 9.1, -5.45, 0.82
    else:
        x, y, h = 10.05, -5.45, 0.94
    w = 0.82
    o.append(box(w + 0.06, w + 0.06, 0.12, (x, y, 0.06), M['dark'], bevel=0.025))
    o.append(box(w, w, h, (x, y, 0.12 + h / 2), M['graphite'], bevel=0.045, segments=2))
    o.append(box(w - 0.10, w - 0.10, 0.08, (x, y, 0.12 + h + 0.04), M['dark'], bevel=0.025))
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(box(0.07, 0.07, h + 0.02, (x + sx * (w / 2 - 0.03), y + sy * (w / 2 - 0.03), 0.12 + h / 2), M['steeldark'], bevel=0.012))
    o.append(box(w - 0.18, 0.05, h * 0.62, (x, y - w / 2 - 0.01, 0.12 + h * 0.52), M['steeldark'], bevel=0.02))
    o.append(bar(w - 0.30, 0.025, 0.07, (x, y - w / 2 - 0.045, 0.12 + h * 0.70), M['em_red']))
    o.append(bar(w - 0.26, 0.025, 0.06, (x, y - w / 2 - 0.045, 0.19), M['hazard']))
    o.append(box(0.36, 0.36, 0.05, (x - 0.06, y + 0.04, 0.12 + h + 0.105), M['steeldark'], bevel=0.015))
    for dx in (-0.22, 0.22):
        o.append(torus(0.06, 0.02, (x + dx, y, 0.12 + h + 0.13), M['steel'], 'X', 10, 5))
    o.append(box(0.16, 0.035, 0.12, (x + 0.22, y - w / 2 - 0.015, 0.36), M['dark'], bevel=0.01))
    o.append(bar(0.10, 0.02, 0.045, (x + 0.22, y - w / 2 - 0.04, 0.37), M['em_teal'] if which == 'a' else M['em_amber']))
    return o


def _gate_signal_pylon():
    o = []
    x, y = 11.05, -2.55
    o.append(box(0.54, 0.54, 0.22, (x, y, 0.11), M['dark'], bevel=0.035))
    o.append(box(0.42, 0.42, 0.12, (x, y, 0.28), M['steeldark'], bevel=0.025))
    o.append(box(0.24, 0.24, 3.30, (x, y, 1.99), M['graphite'], bevel=0.035, segments=2))
    for zz in (0.78, 1.62, 2.46, 3.30):
        o.append(box(0.30, 0.30, 0.10, (x, y, zz), M['steeldark'], bevel=0.02))
    for i, mat in enumerate((M['em_red'], M['em_red'], M['em_redhot'])):
        zz = 2.58 + i * 0.46
        o.append(box(0.34, 0.10, 0.30, (x, y - 0.16, zz), M['dark'], bevel=0.02))
        o.append(bar(0.24, 0.03, 0.18, (x, y - 0.22, zz), mat))
    o.append(box(0.16, 0.06, 0.26, (x, y - 0.15, 1.10), M['dark'], bevel=0.012))
    o.append(bar(0.10, 0.02, 0.08, (x, y - 0.185, 1.15), M['em_teal']))
    o.append(bar(0.40, 0.03, 0.08, (x, y - 0.275, 0.20), M['hazard']))
    o.append(box(0.34, 0.34, 0.10, (x, y, 3.70), M['dark'], bevel=0.025))
    o.append(sphere(0.085, (x, y, 3.82), M['em_redhot'], 8))
    o.append(tube((x + 0.14, y + 0.05, 3.72), (x + 0.14, y + 0.05, 4.18), 0.018, M['steel'], 6))
    o.append(sphere(0.03, (x + 0.14, y + 0.05, 4.20), M['em_amber'], 6))
    return o


def _gate_barrier_arm():
    o = []
    x, y = 11.12, -3.5
    o.append(box(0.36, 0.36, 0.14, (x, y, 0.07), M['dark'], bevel=0.025))
    o.append(box(0.26, 0.26, 0.92, (x, y, 0.60), M['graphite'], bevel=0.035, segments=2))
    o.append(box(0.32, 0.32, 0.09, (x, y, 1.10), M['steeldark'], bevel=0.02))
    o.append(bar(0.28, 0.03, 0.08, (x, y - 0.145, 0.22), M['hazard']))
    o.append(bar(0.05, 0.03, 0.40, (x - 0.10, y - 0.14, 0.72), M['em_red']))
    o.append(sphere(0.05, (x, y, 1.19), M['em_redhot'], 6))
    o.append(cyl(0.10, 0.20, (x, y, 1.16), M['steel'], 'Y', 12, 0.015))
    o.append(box(2.56, 0.09, 0.15, (x - 1.28, y, 1.16), M['steeldark'], bevel=0.025))
    for i in range(5):
        o.append(bar(0.24, 0.03, 0.155, (x - 0.44 - i * 0.46, y - 0.052, 1.16), M['hazard'], rot=(0, rad(38), 0)))
    o.append(bar(0.16, 0.03, 0.155, (x - 2.50, y - 0.052, 1.16), M['em_red']))
    rx = x - 2.48
    o.append(cyl(0.05, 0.90, (rx, y, 0.45), M['steeldark'], 'Z', 10))
    o.append(box(0.20, 0.20, 0.07, (rx, y, 0.035), M['dark'], bevel=0.015))
    o.append(bar(0.14, 0.14, 0.10, (rx, y, 0.95), M['hazard']))
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(cyl(0.028, 0.04, (x + sx * 0.12, y + sy * 0.12, 0.15), M['steel'], 'Z', 6))
    return o


def _gate_lockers():
    o = []
    x, y = 9.9, -4.35
    o.append(box(2.46, 0.56, 0.14, (x, y, 0.07), M['dark'], bevel=0.03))
    o.append(box(2.32, 0.46, 1.72, (x, y, 1.0), M['graphite'], bevel=0.04, segments=2))
    o.append(box(2.50, 0.62, 0.10, (x, y - 0.01, 1.95), M['dark'], bevel=0.03))
    o.append(bar(2.20, 0.03, 0.06, (x, y - 0.32, 1.95), M['em_red']))
    for i in range(4):
        dx = x - 0.87 + i * 0.58
        o.append(box(0.50, 0.05, 1.42, (dx, y - 0.245, 0.96), M['steeldark'], bevel=0.02))
        o.append(bar(0.36, 0.025, 0.05, (dx, y - 0.275, 1.54), M['steel']))
        o.append(box(0.07, 0.035, 0.16, (dx + 0.17, y - 0.28, 0.98), M['dark'], bevel=0.01))
        o.append(bar(0.12, 0.02, 0.05, (dx - 0.06, y - 0.28, 1.22), M['em_teal'] if i == 1 else M['em_amber'] if i == 3 else M['steel']))
        for k in range(2):
            o.append(bar(0.30, 0.02, 0.03, (dx, y - 0.28, 0.44 + k * 0.08), M['steel']))
    o.append(bar(2.10, 0.03, 0.07, (x, y - 0.30, 0.10), M['hazard']))
    for vx in (-0.62, 0.62):
        o.append(box(0.50, 0.34, 0.12, (x + vx, y, 2.06), M['steeldark'], bevel=0.02))
        for i in range(2):
            o.append(bar(0.42, 0.03, 0.035, (x + vx, y - 0.185, 2.04 + i * 0.05), M['steel']))
    return o


def _gate_lamp(which):
    o = []
    if which == 'a':
        x, y, arm = 6.2, -2.15, 1
    else:
        x, y, arm = 11.12, -5.72, -1
    o.append(box(0.36, 0.36, 0.14, (x, y, 0.07), M['dark'], bevel=0.025))
    o.append(box(0.13, 0.13, 2.90, (x, y, 1.59), M['steeldark'], bevel=0.025))
    for zz in (0.55, 1.55, 2.55):
        o.append(box(0.18, 0.18, 0.08, (x, y, zz), M['steel'], bevel=0.012))
    o.append(bar(0.04, 0.035, 1.30, (x, y - 0.075, 1.92), M['em_red']))
    o.append(bar(0.30, 0.03, 0.07, (x, y - 0.19, 0.13), M['hazard']))
    ax = x + arm * 0.34
    o.append(tube((x, y, 2.98), (ax, y, 3.10), 0.038, M['steel'], 8))
    o.append(box(0.44, 0.26, 0.10, (ax + arm * 0.12, y, 3.10), M['dark'], bevel=0.025))
    o.append(bar(0.34, 0.18, 0.03, (ax + arm * 0.12, y, 3.045), M['em_cool']))
    o.append(box(0.14, 0.10, 0.08, (ax + arm * 0.12, y, 3.18), M['steeldark'], bevel=0.012))
    o.append(sphere(0.04, (x - arm * 0.08, y, 3.12), M['em_amber'], 6))
    return o


def _gate_sign():
    o = []
    x, y = 6.22, -3.45
    o.append(box(0.40, 0.56, 0.14, (x, y, 0.07), M['dark'], bevel=0.025))
    for dy in (-0.20, 0.20):
        o.append(box(0.08, 0.08, 1.72, (x, y + dy, 0.98), M['steeldark'], bevel=0.02))
    o.append(box(0.10, 0.66, 0.74, (x, y, 1.86), M['graphite'], bevel=0.03, segments=2))
    o.append(box(0.04, 0.58, 0.66, (x - 0.06, y, 1.86), M['dark'], bevel=0.02))
    for i in range(3):
        o.append(bar(0.025, 0.44, 0.11, (x - 0.085, y, 2.05 - i * 0.20), M['em_red']))
    o.append(bar(0.025, 0.30, 0.05, (x - 0.085, y, 1.56), M['em_amber']))
    o.append(box(0.14, 0.14, 0.10, (x, y, 2.29), M['dark'], bevel=0.015))
    o.append(sphere(0.05, (x, y, 2.36), M['em_redhot'], 6))
    o.append(bar(0.06, 0.50, 0.08, (x, y, 0.13), M['hazard']))
    return o


def _gate_bollards():
    o = []
    for (bx, by) in ((6.9, -3.8), (7.55, -3.8), (8.2, -3.8)):
        o.append(cyl(0.13, 0.05, (bx, by, 0.025), M['dark'], 'Z', 10))
        o.append(cyl(0.085, 0.58, (bx, by, 0.29), M['steeldark'], 'Z', 10, 0.015))
        o.append(cyl(0.095, 0.06, (bx, by, 0.44), M['hazard'], 'Z', 10))
        o.append(cyl(0.07, 0.03, (bx, by, 0.60), M['dark'], 'Z', 8))
        o.append(bar(0.07, 0.07, 0.025, (bx, by, 0.625), M['em_red']))
    return o


# ================================================================ V3 metadata (56 new parts)
META_V3 = {
    # ---- power (west / NW) ----
    'power_chiller': dict(
        label='Coolant Chiller Tower', category='structure', sector='power', zone='west', role='power_chiller',
        description='Tall coolant chiller tower: louver bays, corner armor ribs, red guide strips, top fan shroud with blades, exhaust stack and teal status panel.',
        specs=[['TOWER', '1.70 × 1.70 × 4.2 m'], ['FAN SHROUD', 'Ø 1.32 m · 4 BLADES'], ['STACK', '4.2 m TIP']],
        hotspot=dict(anchor=[0, 1.5, 0], label='COOLANT CHILLER', metric='TOWER 4.2 m · FAN + STACK')),
    'power_tank_a': dict(
        label='Coolant Tank A', category='system', sector='power', zone='west', role='power_tank_a',
        description='Twin-bank coolant tank A: steel canister, domed top, steel bands, red level strip, hazard base ring, ladder rungs and valve stub on a round plinth.',
        specs=[['TANK', 'Ø 0.92 × 2.2 m'], ['BANDS', '2 STEEL + HAZARD'], ['LEVEL', 'RED STRIP']]),
    'power_tank_b': dict(
        label='Coolant Tank B', category='system', sector='power', zone='west', role='power_tank_b',
        description='Twin-bank coolant tank B: steel canister, domed top, steel bands, red level strip, hazard base ring, ladder rungs and valve stub on a round plinth.',
        specs=[['TANK', 'Ø 0.92 × 2.2 m'], ['BANDS', '2 STEEL + HAZARD'], ['LEVEL', 'RED STRIP']]),
    'power_tank_c': dict(
        label='Buffer Tank C', category='system', sector='power', zone='west', role='power_tank_c',
        description='Small vertical buffer tank between pump and turbine: slim steel canister, two bands, red level strip, hazard base, top vent stub and teal gauge.',
        specs=[['TANK', 'Ø 0.52 × 1.6 m'], ['BANDS', '2 STEEL'], ['GAUGE', 'TEAL']]),
    'power_pump': dict(
        label='Pump Skid', category='system', sector='power', zone='west', role='power_pump',
        description='Coolant pump skid: ribbed pump casing with flanges, drive motor with cooling fins, coupling, discharge elbow, red status strip, gauge and hazard base.',
        specs=[['PUMP', 'Ø 0.50 × 0.56 m'], ['MOTOR', '0.42 × 0.40 m'], ['SKID', '1.15 × 0.85 m']]),
    'power_turbine': dict(
        label='Turbine Housing', category='system', sector='power', zone='west', role='power_turbine',
        description='Turbine generator housing: ribbed casing on a skid, inlet drum, red glow band, exhaust stack with amber ring, outlet box, vents and hazard strip.',
        specs=[['CASING', 'Ø 0.72 × 0.92 m'], ['STACK', 'Ø 0.28 m'], ['SKID', '1.50 × 1.00 m']]),
    'power_valves': dict(
        label='Valve Manifold', category='system', sector='power', zone='west', role='power_valves',
        description='Three-valve manifold on a steel header: handwheels with red and hazard rings, valve bodies, support legs, flanged ends and a teal pressure gauge.',
        specs=[['VALVES', '3 HANDWHEELS'], ['HEADER', 'Ø 0.20 × 0.82 m'], ['GAUGE', '1 TEAL']]),
    'power_substation': dict(
        label='Power Substation', category='structure', sector='power', zone='west', role='power_substation',
        description='Step-down substation cabinet: double doors, louver vents, red status strip, hazard base, teal display, roof insulators with bus bar and amber beacon.',
        specs=[['CABINET', '1.28 × 0.98 × 1.56 m'], ['INSULATORS', '3 + BUS BAR'], ['HEIGHT', '1.95 m']]),
    'power_transformer': dict(
        label='Step-Down Transformer', category='system', sector='power', zone='west', role='power_transformer',
        description='Compact transformer bank: finned steel tank, two amber-ringed insulators, red strip, teal status window, hazard base and plinth.',
        specs=[['BANK', '0.62 × 0.52 × 0.76 m'], ['FINS', '4 + 4'], ['INSULATORS', '2 AMBER']]),
    'power_vent': dict(
        label='Exhaust Vent Stack', category='system', sector='power', zone='west', role='power_vent',
        description='Exhaust vent stack: flanged steeldark flue, three steel bands, red glow ring, conical cap with steel collar, amber tip, base grille and feeder pipe.',
        specs=[['STACK', 'Ø 0.52 × 2.6 m'], ['RINGS', '3 STEEL + RED'], ['TIP', '3.0 m']]),
    'power_pipe_a': dict(
        label='Coolant Feed Pipe A', category='system', sector='power', zone='west', role='power_pipe_a',
        description='Coolant feed pipe from the chiller flank down into tank A: header, elbows, flanges, amber flow marker and a red junction collar.',
        specs=[['RUN', '2.6 m'], ['BORE', 'Ø 0.15 m'], ['ELBOWS', '3']]),
    'power_pipe_b': dict(
        label='Coolant Return Pipe B', category='system', sector='power', zone='west', role='power_pipe_b',
        description='Coolant return pipe from tank B across the pump top and up into the turbine: elbows, flange rings, amber flow tag and joint spheres.',
        specs=[['RUN', '3.1 m'], ['BORE', 'Ø 0.14 m'], ['ELBOWS', '4']]),
    'power_pipe_c': dict(
        label='Charge Bus Pipe C', category='system', sector='power', zone='west', role='power_pipe_c',
        description='Overhead charge bus pipe from the turbine rear along the yard edge to the east port: flanges, two elbows, amber marker and a drop to port height.',
        specs=[['RUN', '3.6 m'], ['BORE', 'Ø 0.14 m'], ['PORT', 'EAST EDGE']]),
    'power_control': dict(
        label='District Control Box', category='village', sector='power', zone='west', role='power_control',
        description='Slim yard control pedestal at the south edge: graphite cabinet, teal screen, red strip, three hazard buttons, steel readouts and cap.',
        specs=[['CABINET', '0.50 × 0.16 × 1.02 m'], ['SCREEN', 'TEAL'], ['BUTTONS', '3']]),
    'power_ladder': dict(
        label='Chiller Service Ladder', category='village', sector='power', zone='west', role='power_ladder',
        description='Steel service ladder on the chiller front: two rails, seven rungs and three standoff brackets.',
        specs=[['RAILS', '2 × 2.8 m'], ['RUNGS', '7'], ['STANDS', '3']]),
    # ---- comms (east / NE) ----
    'comms_tower_base': dict(
        label='Uplink Tower Base', category='structure', sector='comms', zone='east', role='comms_tower_base',
        description='Armored uplink tower base: chamfered graphite block, red edge strips, front louver, teal panel, hazard chevrons, mast socket and deck equipment cabinet.',
        specs=[['PLATFORM', '2.20 × 2.20 × 1.0 m'], ['DECK', '1.0 m'], ['MAST SOCKET', 'Ø 0.44 m']]),
    'comms_mast': dict(
        label='Uplink Mast', category='system', sector='comms', zone='east', role='comms_mast',
        description='Lattice-to-tube uplink mast to 6.4 m: four tapering legs, two braced bays, square rings, stepped steel tubes, red bands, two cross arms and conduit.',
        specs=[['LATTICE', '4 LEGS · 2 BAYS'], ['TOP', '6.4 m'], ['ARMS', '2 CROSS ARMS + RED TIPS']]),
    'comms_main_dish': dict(
        label='Main Uplink Dish', category='system', sector='comms', zone='east', role='comms_main_dish',
        description='1.6 m parabolic uplink dish aimed front-left: double-sided dish, steel rim, three-strut feed horn with red tip, amber rim nodes, rear bracket and teal pack.',
        specs=[['DISH', 'Ø 1.60 m'], ['FEED', '3-STRUT HORN'], ['AIM', 'FRONT-LEFT · 6.3 m']],
        hotspot=dict(anchor=[0, 0.2, 0], label='UPLINK DISH', metric='Ø 1.6 m · 6.3 m TIP')),
    'comms_secondary_dish': dict(
        label='Relay Dish', category='system', sector='comms', zone='east', role='comms_secondary_dish',
        description='1.0 m relay dish on the west mast arm: double-sided dish, steel rim, three struts, amber feed tip, mount arm and red back pack.',
        specs=[['DISH', 'Ø 1.00 m'], ['FEED', '3-STRUT HORN'], ['ARM', 'WEST SIDE']]),
    'comms_relay_a': dict(
        label='Relay Cabinet A', category='system', sector='comms', zone='east', role='comms_relay_a',
        description='West relay cabinet: graphite body, plinth, top cap, front louver, red status strip, teal LED, hazard base, roof beacon and side conduit.',
        specs=[['CABINET', '0.70 × 0.55 × 1.54 m'], ['LOUVER', '4 SLATS'], ['STUB', 'AMBER TIP']]),
    'comms_relay_b': dict(
        label='Relay Cabinet B', category='system', sector='comms', zone='east', role='comms_relay_b',
        description='East relay cabinet: graphite body, plinth, top cap, front louver, red status strip, teal LED, hazard base, roof beacon and side conduit.',
        specs=[['CABINET', '0.70 × 0.55 × 1.54 m'], ['LOUVER', '4 SLATS'], ['STUB', 'AMBER TIP']]),
    'comms_blade_a': dict(
        label='Antenna Blade A', category='system', sector='comms', zone='east', role='comms_blade_a',
        description='East antenna blade on the upper mast: slanted whip with amber tip, dark fin, red marker band and a short dipole stub with red tip.',
        specs=[['WHIP', '1.45 m'], ['FIN', '0.26 × 0.95 m'], ['TIP', 'AMBER + RED']]),
    'comms_blade_b': dict(
        label='Antenna Blade B', category='system', sector='comms', zone='east', role='comms_blade_b',
        description='North antenna blade on the mid mast: slanted whip with amber tip, dark fin, red marker band and a short dipole stub with red tip.',
        specs=[['WHIP', '1.30 m'], ['FIN', '0.26 × 0.95 m'], ['TIP', 'AMBER + RED']]),
    'comms_beacon': dict(
        label='Spire Beacon', category='system', sector='comms', zone='east', role='comms_beacon',
        description='Spire-top beacon assembly: steeldark base, dark lamp drum, two red rings, red-hot core sphere, crossed steel braces and three amber outrigger lamps.',
        specs=[['CORE', 'RED HOT SPHERE'], ['RINGS', '2 RED'], ['OUTRIGGERS', '3 AMBER']]),
    'comms_holo_emitter': dict(
        label='Sky-Board Projector', category='system', sector='comms', zone='east', role='comms_holo_emitter',
        description='Sky-board projector housing at the spire foot: plinth, graphite column, front service panel, red strip, heat fins, gimbal yoke and tilted emitter head.',
        specs=[['HEAD', 'TILT 38° UP-FRONT'], ['YOKE', '2 ARMS'], ['HEIGHT', '2.0 m']]),
    'comms_holo_lens': dict(
        label='Projector Lens Array', category='system', sector='comms', zone='east', role='comms_holo_lens',
        description='Tilted projector lens plate: two teal lenses, one larger cool lens, red rings, dark barrels and a red hot emitter node for the sky-board beam.',
        specs=[['LENSES', '3 (2 TEAL + 1 COOL)'], ['TILT', '38° UP-FRONT'], ['BEAM', 'SKY BOARD']]),
    'comms_ladder': dict(
        label='Mast Service Ladder', category='village', sector='comms', zone='east', role='comms_ladder',
        description='Short steel service ladder up the tower base front: two rails, five rungs and two standoff brackets.',
        specs=[['HEIGHT', '0.96 m'], ['RUNGS', '5'], ['STANDS', '2']]),
    # ---- fab (west / SW) ----
    'fab_hall': dict(
        label='Fabrication Hall', category='structure', sector='fab', zone='west', role='fab_hall',
        description='Fabrication hall shell: graphite block on a plinth, corner pilasters, armor bands, front roll-up door, front louver, east loading door, pipes and red strips.',
        specs=[['HALL', '3.0 × 3.0 × 3.0 m'], ['ROLL DOOR', '1.3 m FRONT'], ['LOAD DOOR', 'EAST FACE']]),
    'fab_roof': dict(
        label='Hall Roof & Skylights', category='structure', sector='fab', zone='west', role='fab_roof',
        description='Hall roof assembly: overhanging slab, parapet rails, three tilted cool skylight strips, ridge vent with red strip, exhaust boxes and two beacons.',
        specs=[['ROOF', '3.24 × 3.24 m'], ['SKYLIGHTS', '3 COOL STRIPS'], ['VENTS', '2 UNITS']]),
    'fab_loading_bay': dict(
        label='Loading Bay Dock', category='structure', sector='fab', zone='west', role='fab_loading_bay',
        description='Loading bay dock on the hall east face: raised graphite platform, steel top, hazard lip, rubber bumpers, shutter frame with slats and a teal scanner post.',
        specs=[['DOCK', '0.75 × 1.52 × 0.48 m'], ['SHUTTER', '5 SLATS'], ['BUMPERS', '2 RUBBER']]),
    'fab_steps': dict(
        label='Dock Steps', category='village', sector='fab', zone='west', role='fab_steps',
        description='Three steel treads stepping down from the loading dock corner with hazard edges and two dark side stringers.',
        specs=[['TREADS', '3'], ['WIDTH', '0.64 m'], ['EDGE', 'HAZARD']]),
    'fab_conveyor_frame': dict(
        label='Conveyor Frame', category='system', sector='fab', zone='west', role='fab_conveyor_frame',
        description='Conveyor support frame from dock to yard: twin steel rails, six legs with feet, end plates, cross braces, drive motor with red strip and hazard edges.',
        specs=[['FRAME', '1.70 × 0.62 m'], ['TOP', '0.84 m'], ['LEGS', '6 + BRACES']]),
    'fab_conveyor_belt': dict(
        label='Conveyor Belt', category='system', sector='fab', zone='west', role='fab_conveyor_belt',
        description='Moving conveyor belt: rubber bed, five steel rollers, amber guide strips, a strapped crate riding east and a red sensor arch at the end.',
        specs=[['BELT', '1.58 × 0.48 m'], ['ROLLERS', '5'], ['LOAD', '1 CRATE']],
        hotspot=dict(anchor=[0, 0.16, 0], label='CONVEYOR BELT', metric='1.58 m · 5 ROLLERS')),
    'fab_press_frame': dict(
        label='Stamping Press Frame', category='system', sector='fab', zone='west', role='fab_press_frame',
        description='Four-column stamping press frame: bolted bolster, steel die plate, heavy columns, graphite crown with red strips, rear flywheel, guide bars and gauge cluster.',
        specs=[['FRAME', '1.30 × 1.00 × 2.86 m'], ['COLUMNS', '4'], ['FLYWHEEL', 'Ø 0.54 m']],
        hotspot=dict(anchor=[0, 0.95, 0], label='STAMPING PRESS', metric='2.9 m · 4-COLUMN · 40 t')),
    'fab_press_ram': dict(
        label='Press Ram & Die', category='system', sector='fab', zone='west', role='fab_press_ram',
        description='Stamping press ram: graphite slide block, steel top plate, die block, red strip, hazard stripes, piston rod with collar and two guide posts.',
        specs=[['RAM', '0.80 × 0.62 m'], ['STROKE', '0.50 m'], ['DIE', '0.60 × 0.44 m']]),
    'fab_weld_arm': dict(
        label='Weld Robot Arm', category='system', sector='fab', zone='west', role='fab_weld_arm',
        description='Pedestal weld robot: bolted base, column, shoulder joint with amber ring, upper arm, elbow, forearm, wrist, torch cone with red-hot tip and cable loop.',
        specs=[['REACH', '1.35 m'], ['JOINTS', '2 + WRIST'], ['TORCH', 'RED HOT TIP']]),
    'fab_hopper': dict(
        label='Feed Hopper', category='system', sector='fab', zone='west', role='fab_hopper',
        description='Four-leg feed hopper behind the press: steel legs, braced frame, graphite frustum bin, dark rim, hazard tag, red level strip and chute with amber gate.',
        specs=[['BIN', 'Ø 0.80 m TOP'], ['HEIGHT', '1.75 m'], ['LEGS', '4 + TIES']]),
    'fab_rack_a': dict(
        label='Parts Rack A', category='system', sector='fab', zone='west', role='fab_rack_a',
        description='Steel storage rack beside the dock: four posts, four shelves, cross braces, six dark and red bins, hazard base and red/teal/amber tags.',
        specs=[['RACK', '0.86 × 0.56 × 1.92 m'], ['SHELVES', '4'], ['BINS', '6']]),
    'fab_rack_b': dict(
        label='Parts Rack B', category='system', sector='fab', zone='west', role='fab_rack_b',
        description='Wide storage rack in front of the hall: four posts, four shelves, cross braces, twelve bins in three columns, hazard base and red/teal/amber tags.',
        specs=[['RACK', '1.20 × 0.50 × 1.98 m'], ['SHELVES', '4'], ['BINS', '12']]),
    'fab_pallet': dict(
        label='Crate Pallet', category='village', sector='fab', zone='west', role='fab_pallet',
        description='Freight pallet with three runners, five deck boards, two strapped crates, one small top box, a red strap and hazard label.',
        specs=[['PALLET', '0.72 × 0.56 m'], ['CRATES', '2 + TOP BOX'], ['STRAP', 'RED']]),
    'fab_crates': dict(
        label='Crate Stack', category='village', sector='fab', zone='west', role='fab_crates',
        description='Stacked shipping crates by the press: dark skid, banded steel crate with red strap, graphite top crate with dark lid, hazard and amber labels.',
        specs=[['CRATES', '2'], ['TOP', '1.02 m'], ['STRAP', 'RED + HAZARD']]),
    'fab_crane_mast': dict(
        label='Crane Mast', category='system', sector='fab', zone='west', role='fab_crane_mast',
        description='Yard jib crane mast: bolted base plate, steeldark column, five steel collars, eight ladder rungs with rails, red guide strip and amber beacon.',
        specs=[['MAST', '4.1 m TOP'], ['LADDER', '8 RUNGS'], ['BASE', '0.56 m']]),
    'fab_crane_jib': dict(
        label='Crane Jib & Hoist', category='system', sector='fab', zone='west', role='fab_crane_jib',
        description='Slewing jib crane head: dark slew drum, steeldark arm with hazard strip, counterweight, A-frame post with tie rod, trolley, cable, hook block and ring.',
        specs=[['JIB', '1.95 m · 4.4 m HIGH'], ['TROLLEY', '1 + HOOK'], ['TIE ROD', '1']]),
    'fab_control_console': dict(
        label='Yard Control Console', category='system', sector='fab', zone='west', role='fab_control_console',
        description='Sloped yard control console at the street edge: graphite pedestal, tilted steel top, teal screen, three buttons with one red, red strip, hazard base and conduit.',
        specs=[['SCREEN', 'TEAL · TILT 24°'], ['BUTTONS', '3 (1 RED)'], ['HEIGHT', '1.1 m']]),
    'fab_sign': dict(
        label='Hall Sign & Beacon', category='village', sector='fab', zone='west', role='fab_sign',
        description='Rooftop hall sign on two steel legs: dark housing, graphite face, three red bars, amber underline and a red-hot corner beacon.',
        specs=[['SIGN', '1.62 × 0.60 m'], ['BARS', '3 RED + AMBER'], ['BEACON', 'RED HOT']]),
    # ---- gate (east / SE + plaza) ----
    'gate_drone_pad': dict(
        label='Drone Landing Pad', category='structure', sector='gate', zone='east', role='gate_drone_pad',
        description='Drone landing pad: dark slab with basalt deck, steel and teal landing rings, red ring and cross marks, hazard corner brackets and amber corner lights.',
        specs=[['PAD', '2.04 × 2.04 m'], ['RINGS', '3 CONCENTRIC'], ['LIGHTS', 'RED + AMBER']],
        hotspot=dict(anchor=[0, 0.22, 0], label='DRONE PAD', metric='Ø 2.0 m · 3 RINGS + 4 CLAMPS')),
    'gate_dock_clamps': dict(
        label='Drone Dock Clamps', category='system', sector='gate', zone='east', role='gate_dock_clamps',
        description='Four drone dock clamp arms on the pad corners: dark bases, steel pivots, angled steel arms, red strips, hazard plates and amber tip lamps.',
        specs=[['CLAMPS', '4 ARMS'], ['REACH', '0.30 m'], ['TIPS', 'RED + AMBER']]),
    'gate_cargo_pod_a': dict(
        label='Cargo Pod A', category='system', sector='gate', zone='east', role='gate_cargo_pod_a',
        description='Armored cargo pod A: graphite body on a dark skid, steel corner rails, front armor plate, red strip, hazard band, top hatch, two lifting lugs and teal tag.',
        specs=[['POD', '0.82 × 0.82 × 1.06 m'], ['TAG', 'TEAL'], ['LUGS', '2']]),
    'gate_cargo_pod_b': dict(
        label='Cargo Pod B', category='system', sector='gate', zone='east', role='gate_cargo_pod_b',
        description='Tall armored cargo pod B: graphite body on a dark skid, steel corner rails, front armor plate, red strip, hazard band, top hatch, two lifting lugs and amber tag.',
        specs=[['POD', '0.82 × 0.82 × 1.18 m'], ['TAG', 'AMBER'], ['LUGS', '2']]),
    'gate_signal_pylon': dict(
        label='Signal Pylon', category='structure', sector='gate', zone='east', role='gate_signal_pylon',
        description='Signal pylon: stepped base, graphite post with four steel collars, three stacked red signal lights, teal sensor, hazard band, top beacon and amber mast.',
        specs=[['PYLON', '4.2 m TOP'], ['LIGHTS', '3 RED STACK'], ['BEACON', 'RED HOT']]),
    'gate_barrier_arm': dict(
        label='Barrier Arm', category='system', sector='gate', zone='plaza', role='gate_barrier_arm',
        description='Lane barrier: graphite post with hazard band, red strip, red-hot lamp, steel pivot hub, 2.56 m striped arm with red tip and a far-end rest post.',
        specs=[['ARM', '2.56 m'], ['CLEARANCE', '1.16 m'], ['REST', '1 POST']]),
    'gate_lockers': dict(
        label='Delivery Lockers', category='structure', sector='gate', zone='east', role='gate_lockers',
        description='Four-door delivery locker bank: graphite unit on a dark plinth, four steel doors with handles and vents, red top strip, hazard base and two roof vents.',
        specs=[['DOORS', '4'], ['UNIT', '2.40 × 0.60 × 2.1 m'], ['TOP', 'RED STRIP']]),
    'gate_lamp_a': dict(
        label='Street Lamp A', category='village', sector='gate', zone='plaza', role='gate_lamp_a',
        description='West street lamp: dark base, steeldark pole with steel collars, red strip, hazard band, arm reaching east with dark head and cool light bar.',
        specs=[['HEIGHT', '3.2 m'], ['LAMP', 'COOL BAR'], ['ARM', '+X 0.46 m']]),
    'gate_lamp_b': dict(
        label='Street Lamp B', category='village', sector='gate', zone='east', role='gate_lamp_b',
        description='East street lamp: dark base, steeldark pole with steel collars, red strip, hazard band, arm reaching west with dark head and cool light bar.',
        specs=[['HEIGHT', '3.2 m'], ['LAMP', 'COOL BAR'], ['ARM', '-X 0.46 m']]),
    'gate_sign': dict(
        label='District Sign', category='village', sector='gate', zone='plaza', role='gate_sign',
        description='Freestanding district sign: dark base, two steel posts, graphite board with dark face, three red bars, amber underline, hazard base and red-hot beacon.',
        specs=[['BOARD', '0.66 × 0.74 m'], ['BARS', '3 RED + AMBER'], ['HEIGHT', '2.4 m']]),
    'gate_bollards': dict(
        label='Edge Bollards', category='village', sector='gate', zone='plaza', role='gate_bollards',
        description='Three short edge bollards along the pad approach: dark feet, steeldark posts, hazard bands, dark caps and red cap bars.',
        specs=[['BOLLARDS', '3'], ['HEIGHT', '0.63 m'], ['CAPS', 'RED']]),
}

# ================================================================ PHASE B — RING CITY (6 blocks on a circular crown, 90 parts)
# All coordinates below are Three-space [x, y, z] (y up, +z front/camera) unless suffixed _bl (Blender Z-up).
# Blocks sit on a ring radius 11.0 at bearings 0/60/120/180/240/300 deg; every block faces radially outward
# (local +z = outward). Existing Phase A clusters are rigidly rotated by their new bearing and translated to
# their new block center; gate/depot parts and all new parts are placed in block-local coordinates.

CITY_CENTERS = {
    'gate': (0.0, 11.0), 'depot': (9.53, 5.5), 'comms': (9.53, -5.5),
    'core': (0.0, -11.0), 'power': (-9.53, -5.5), 'fab': (-9.53, 5.5),
}
CITY_BEARING = {'gate': 0, 'depot': 60, 'comms': 120, 'core': 180, 'power': 240, 'fab': 300}
CITY_BLOCK_SECTORS = ('core', 'power', 'comms', 'fab', 'gate', 'depot')
CITY_SECTOR_ORDER = ('city', 'core', 'power', 'comms', 'fab', 'gate', 'depot')

SECTOR_META = [
    dict(id='gate', label='Gate & Watch', center=[0.0, 0.0, 11.0], radius=4.4, owner_agent='shibu', ports=[
        dict(id='gate_in_depot', label='CARGO IN', pos=[3.8, 1.2, 11.0], dir=[1, 0, 0], flow='in'),
        dict(id='gate_out_fab', label='RETURN OUT', pos=[-3.85, 1.25, 11.0], dir=[-1, 0, 0], flow='out'),
    ]),
    dict(id='depot', label='Depot & Relay', center=[9.53, 0.0, 5.5], radius=4.4, owner_agent='darkness-shibu', ports=[
        dict(id='depot_in_comms', label='RELAY IN', pos=[11.43, 1.2, 2.209], dir=[0.5, 0, -0.866], flow='in'),
        dict(id='depot_out_gate', label='CARGO OUT', pos=[7.655, 1.3, 8.7475], dir=[-0.5, 0, 0.866], flow='out'),
    ]),
    dict(id='comms', label='Comms Spire', center=[9.53, 0.0, -5.5], radius=4.0, owner_agent='fumiriya', ports=[
        dict(id='comms_in_core', label='UPLINK IN', pos=[7.63, 1.2, -8.791], dir=[-0.5, 0, -0.866], flow='in'),
        dict(id='comms_out_depot', label='RELAY OUT', pos=[11.38, 1.3, -2.296], dir=[0.5, 0, 0.866], flow='out'),
    ]),
    dict(id='core', label='Core Citadel', center=[0.0, 0.0, -11.0], radius=4.6, owner_agent='shino', ports=[
        dict(id='core_in_power', label='CHARGE IN', pos=[-3.85, 1.2, -12.2], dir=[-1, 0, 0], flow='in'),
        dict(id='core_out_comms', label='UPLINK OUT', pos=[3.95, 1.2, -12.2], dir=[1, 0, 0], flow='out'),
    ]),
    dict(id='power', label='Power & Coolant', center=[-9.53, 0.0, -5.5], radius=4.2, owner_agent='vita', ports=[
        dict(id='power_in_fab', label='KIT IN', pos=[-11.405, 1.2, -2.2525], dir=[-0.5, 0, 0.866], flow='in'),
        dict(id='power_out_core', label='CHARGE OUT', pos=[-7.63, 1.3, -8.791], dir=[0.5, 0, -0.866], flow='out'),
    ]),
    dict(id='fab', label='Fab Works', center=[-9.53, 0.0, 5.5], radius=4.4, owner_agent='victoria-rubin', ports=[
        dict(id='fab_in_gate', label='KIT IN', pos=[-7.655, 1.2, 8.7475], dir=[0.5, 0, 0.866], flow='in'),
        dict(id='fab_out_power', label='KIT OUT', pos=[-11.455, 1.3, 2.166], dir=[-0.5, 0, -0.866], flow='out'),
    ]),
]

# Every entry: src_pivot_bl (old Blender pivot = origin for the yaw rotation), target_pivot_bl (new node translation),
# yaw (deg, Blender Z rotation == Three Y rotation), offset (Three-space explodeOffset), serviceStage 0..2.
CITY_PLAN = [
    {'name': 'city_crown', 'sector': 'city', 'label': 'City Crown', 'category': 'structure', 'role': 'city_crown', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [0.0, 0.0, -0.05], 'yaw': 0, 'offset': [0, -0.35, 0], 'serviceStage': 0},
    {'name': 'city_hub', 'sector': 'city', 'label': 'Relay Hub', 'category': 'structure', 'role': 'city_hub', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [0, 0, 0.02], 'yaw': 0, 'offset': [0, 0.4, 0], 'serviceStage': 1},
    {'name': 'city_bridge_gate', 'sector': 'city', 'label': 'Gate Bridge', 'category': 'structure', 'role': 'city_bridge_gate', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [0.0, -5.0, 0.02], 'yaw': 0, 'offset': [0.0, 0.15, 0.25], 'serviceStage': 0},
    {'name': 'city_bridge_depot', 'sector': 'city', 'label': 'Depot Bridge', 'category': 'structure', 'role': 'city_bridge_depot', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [4.3301, -2.5, 0.02], 'yaw': 60, 'offset': [0.2165, 0.15, 0.125], 'serviceStage': 0},
    {'name': 'city_bridge_comms', 'sector': 'city', 'label': 'Comms Bridge', 'category': 'structure', 'role': 'city_bridge_comms', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [4.3301, 2.5, 0.02], 'yaw': 120, 'offset': [0.2165, 0.15, -0.125], 'serviceStage': 0},
    {'name': 'city_bridge_core', 'sector': 'city', 'label': 'Core Bridge', 'category': 'structure', 'role': 'city_bridge_core', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [0.0, 5.0, 0.02], 'yaw': 180, 'offset': [0.0, 0.15, -0.25], 'serviceStage': 0},
    {'name': 'city_bridge_power', 'sector': 'city', 'label': 'Power Bridge', 'category': 'structure', 'role': 'city_bridge_power', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [-4.3301, 2.5, 0.02], 'yaw': 240, 'offset': [-0.2165, 0.15, -0.125], 'serviceStage': 0},
    {'name': 'city_bridge_fab', 'sector': 'city', 'label': 'Fab Bridge', 'category': 'structure', 'role': 'city_bridge_fab', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [-4.3301, -2.5, 0.02], 'yaw': 300, 'offset': [-0.2165, 0.15, 0.125], 'serviceStage': 0},
    {'name': 'core_terrace', 'sector': 'core', 'label': 'Core Terrace', 'category': 'structure', 'role': 'core_terrace', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [0, 11, 0], 'yaw': 180, 'offset': [0.0, 0.12, -0.18], 'serviceStage': 0},
    {'name': 'power_terrace', 'sector': 'power', 'label': 'Power Terrace', 'category': 'structure', 'role': 'power_terrace', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [-9.53, 5.5, 0], 'yaw': 240, 'offset': [-0.1559, 0.12, -0.09], 'serviceStage': 0},
    {'name': 'comms_terrace', 'sector': 'comms', 'label': 'Comms Terrace', 'category': 'structure', 'role': 'comms_terrace', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [9.53, 5.5, 0], 'yaw': 120, 'offset': [0.1559, 0.12, -0.09], 'serviceStage': 0},
    {'name': 'fab_terrace', 'sector': 'fab', 'label': 'Fab Terrace', 'category': 'structure', 'role': 'fab_terrace', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [-9.53, -5.5, 0], 'yaw': 300, 'offset': [-0.1559, 0.12, 0.09], 'serviceStage': 0},
    {'name': 'gate_terrace', 'sector': 'gate', 'label': 'Gate Terrace', 'category': 'structure', 'role': 'gate_terrace', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [0, -11, 0], 'yaw': 0, 'offset': [0.0, 0.12, 0.18], 'serviceStage': 0},
    {'name': 'depot_terrace', 'sector': 'depot', 'label': 'Depot Terrace', 'category': 'structure', 'role': 'depot_terrace', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [9.53, -5.5, 0], 'yaw': 60, 'offset': [0.1559, 0.12, 0.09], 'serviceStage': 0},
    {'name': 'Bunker_Hull', 'sector': 'core', 'label': 'Bunker Hull', 'category': 'structure', 'role': 'shell', 'src_pivot_bl': [-0.7, 0.6, 0.55], 'target_pivot_bl': [0.14, 10.4, 0.55], 'yaw': 180, 'offset': [0.0, -0.0725, -0.0], 'serviceStage': 0},
    {'name': 'Bunker_RoofHatch', 'sector': 'core', 'label': 'Roof Hatch', 'category': 'system', 'role': 'hatch', 'src_pivot_bl': [0.55, 0.6, 2.22], 'target_pivot_bl': [-1.11, 10.4, 2.22], 'yaw': 180, 'offset': [0.0, 2.175, -0.116], 'serviceStage': 1},
    {'name': 'Bunker_TowerCap', 'sector': 'core', 'label': 'Tower Cap', 'category': 'system', 'role': 'tower_cap', 'src_pivot_bl': [-2.55, 1.35, 4.55], 'target_pivot_bl': [1.99, 9.65, 4.55], 'yaw': 180, 'offset': [-0.0, 2.1025, 0.0725], 'serviceStage': 0},
    {'name': 'Bunker_Core', 'sector': 'core', 'label': 'Core Reactor', 'category': 'system', 'role': 'core', 'src_pivot_bl': [0.55, 0.6, 1.18], 'target_pivot_bl': [-1.11, 10.4, 1.18], 'yaw': 180, 'offset': [0.0, 1.566, -0.0], 'serviceStage': 2},
    {'name': 'Bunker_CoreRings', 'sector': 'core', 'label': 'Core Rings', 'category': 'system', 'role': 'core_rings', 'src_pivot_bl': [0.55, 0.6, 1.3], 'target_pivot_bl': [-1.11, 10.4, 1.3], 'yaw': 180, 'offset': [0.0, 2.349, -0.899], 'serviceStage': 2},
    {'name': 'Bunker_PowerCell', 'sector': 'core', 'label': 'Power Cell Bank', 'category': 'system', 'role': 'power_cell', 'src_pivot_bl': [2.38, 0.55, 0.82], 'target_pivot_bl': [-2.94, 10.45, 0.82], 'yaw': 180, 'offset': [-1.6675, 0.261, -0.0], 'serviceStage': 1},
    {'name': 'Bunker_PowerCellA', 'sector': 'core', 'label': 'Power Cell A', 'category': 'system', 'role': 'power_cell_a', 'src_pivot_bl': [2.38, 0.29, 0.78], 'target_pivot_bl': [-2.94, 10.71, 0.78], 'yaw': 180, 'offset': [-2.001, 0.754, -0.899], 'serviceStage': 1},
    {'name': 'Bunker_PowerCellB', 'sector': 'core', 'label': 'Power Cell B', 'category': 'system', 'role': 'power_cell_b', 'src_pivot_bl': [2.38, 0.81, 0.78], 'target_pivot_bl': [-2.94, 10.19, 0.78], 'yaw': 180, 'offset': [-2.001, 1.276, 0.899], 'serviceStage': 1},
    {'name': 'Bunker_CommsArray', 'sector': 'core', 'label': 'Comms Mast', 'category': 'system', 'role': 'comms', 'src_pivot_bl': [-2.55, 1.35, 5.55], 'target_pivot_bl': [1.99, 9.65, 5.55], 'yaw': 180, 'offset': [-0.0, 1.3775, 0.174], 'serviceStage': 1},
    {'name': 'Bunker_CommsDish', 'sector': 'core', 'label': 'Comms Dish', 'category': 'system', 'role': 'comms_dish', 'src_pivot_bl': [-2.55, 1.35, 6.0], 'target_pivot_bl': [1.99, 9.65, 6.0], 'yaw': 180, 'offset': [0.7975, 1.8125, -0.87], 'serviceStage': 2},
    {'name': 'Bunker_CommsBlade', 'sector': 'core', 'label': 'Blade Antennas', 'category': 'system', 'role': 'comms_blade', 'src_pivot_bl': [-2.85, 1.65, 5.75], 'target_pivot_bl': [2.29, 9.35, 5.75], 'yaw': 180, 'offset': [0.725, 2.2475, 0.464], 'serviceStage': 1},
    {'name': 'Bunker_Counter', 'sector': 'core', 'label': 'Service Counter', 'category': 'system', 'role': 'counter', 'src_pivot_bl': [0.72, -0.75, 0.95], 'target_pivot_bl': [-1.28, 11.75, 0.95], 'yaw': 180, 'offset': [0.0, 0.116, -1.595], 'serviceStage': 0},
    {'name': 'Bunker_Shutter', 'sector': 'core', 'label': 'Roll Shutter', 'category': 'system', 'role': 'shutter', 'src_pivot_bl': [0.78, -0.64, 1.5], 'target_pivot_bl': [-1.34, 11.64, 1.5], 'yaw': 180, 'offset': [0.0, 0.725, -2.494], 'serviceStage': 1},
    {'name': 'Bunker_Canopy', 'sector': 'core', 'label': 'Armored Canopy', 'category': 'structure', 'role': 'canopy', 'src_pivot_bl': [-1.15, -1.05, 2.35], 'target_pivot_bl': [0.59, 12.05, 2.35], 'yaw': 180, 'offset': [0.116, 1.3775, -0.7975], 'serviceStage': 0},
    {'name': 'Bunker_CanopyFrame', 'sector': 'core', 'label': 'Canopy Frame', 'category': 'structure', 'role': 'canopy_frame', 'src_pivot_bl': [-0.5, -2.18, 1.15], 'target_pivot_bl': [-0.06, 13.18, 1.15], 'yaw': 180, 'offset': [0.116, 1.073, -0.957], 'serviceStage': 1},
    {'name': 'Bunker_CanopyWings', 'sector': 'core', 'label': 'Canopy Wing Panels', 'category': 'structure', 'role': 'canopy_wings', 'src_pivot_bl': [-0.5, -1.45, 2.38], 'target_pivot_bl': [-0.06, 12.45, 2.38], 'yaw': 180, 'offset': [0.174, 2.61, -0.899], 'serviceStage': 0},
    {'name': 'Bunker_VentStack', 'sector': 'core', 'label': 'Exhaust Stack', 'category': 'system', 'role': 'vent_stack', 'src_pivot_bl': [-3.35, -0.15, 1.05], 'target_pivot_bl': [2.79, 11.15, 1.05], 'yaw': 180, 'offset': [1.2325, 0.725, -0.145], 'serviceStage': 1},
    {'name': 'Bunker_VentCap', 'sector': 'core', 'label': 'Exhaust Cap', 'category': 'system', 'role': 'vent_cap', 'src_pivot_bl': [-3.38, -0.21, 2.2], 'target_pivot_bl': [2.82, 11.21, 2.2], 'yaw': 180, 'offset': [1.2325, 1.334, -0.145], 'serviceStage': 0},
    {'name': 'Bunker_CableRig', 'sector': 'core', 'label': 'Cable Harness', 'category': 'system', 'role': 'cable_rig', 'src_pivot_bl': [-0.35, 0.35, 2.85], 'target_pivot_bl': [-0.21, 10.65, 2.85], 'yaw': 180, 'offset': [0.0, 1.015, -0.609], 'serviceStage': 1},
    {'name': 'Bunker_CableTray', 'sector': 'core', 'label': 'Cable Tray', 'category': 'system', 'role': 'cable_tray', 'src_pivot_bl': [-0.58, -0.27, 2.4], 'target_pivot_bl': [0.02, 11.27, 2.4], 'yaw': 180, 'offset': [0.0, 2.349, -1.131], 'serviceStage': 0},
    {'name': 'power_chiller', 'sector': 'power', 'label': 'Coolant Chiller', 'category': 'structure', 'role': 'power_chiller', 'src_pivot_bl': [-10.8, 3.4, 1.2], 'target_pivot_bl': [-7.9805, 6.6838, 1.2], 'yaw': 240, 'offset': [0.2549, 0.45, -0.1415], 'serviceStage': 0},
    {'name': 'power_tank_a', 'sector': 'power', 'label': 'Coolant Tank A', 'category': 'system', 'role': 'power_tank_a', 'src_pivot_bl': [-11.1, 1.42, 0.9], 'target_pivot_bl': [-9.5452, 7.9337, 0.9], 'yaw': 240, 'offset': [0.5366, 0.9, -0.7294], 'serviceStage': 1},
    {'name': 'power_tank_b', 'sector': 'power', 'label': 'Coolant Tank B', 'category': 'system', 'role': 'power_tank_b', 'src_pivot_bl': [-9.95, 1.42, 0.9], 'target_pivot_bl': [-10.1202, 6.9377, 0.9], 'yaw': 240, 'offset': [-0.4745, 1.25, -0.6781], 'serviceStage': 1},
    {'name': 'power_tank_c', 'sector': 'power', 'label': 'Buffer Tank C', 'category': 'system', 'role': 'power_tank_c', 'src_pivot_bl': [-8.05, 2.48, 0.8], 'target_pivot_bl': [-10.1522, 4.7623, 0.8], 'yaw': 240, 'offset': [0.5397, 0.95, -0.0348], 'serviceStage': 1},
    {'name': 'power_pump', 'sector': 'power', 'label': 'Pump Skid', 'category': 'system', 'role': 'power_pump', 'src_pivot_bl': [-8.55, 1.55, 0.45], 'target_pivot_bl': [-10.7076, 5.6603, 0.45], 'yaw': 240, 'offset': [-0.5196, 0.9, -0.3], 'serviceStage': 1},
    {'name': 'power_turbine', 'sector': 'power', 'label': 'Turbine Housing', 'category': 'system', 'role': 'power_turbine', 'src_pivot_bl': [-8.65, 3.45, 0.66], 'target_pivot_bl': [-9.0122, 4.7969, 0.66], 'yaw': 240, 'offset': [0.2964, 1.2, 0.2866], 'serviceStage': 1},
    {'name': 'power_valves', 'sector': 'power', 'label': 'Valve Manifold', 'category': 'system', 'role': 'power_valves', 'src_pivot_bl': [-9.8, 2.24, 0.4], 'target_pivot_bl': [-9.4851, 6.3978, 0.4], 'yaw': 240, 'offset': [-0.0232, 1.3, -0.3598], 'serviceStage': 1},
    {'name': 'power_substation', 'sector': 'power', 'label': 'Power Substation', 'category': 'structure', 'role': 'power_substation', 'src_pivot_bl': [-6.95, 1.6, 0.85], 'target_pivot_bl': [-11.4643, 4.2496, 0.85], 'yaw': 240, 'offset': [0.0461, 0.32, -0.3198], 'serviceStage': 0},
    {'name': 'power_transformer', 'sector': 'power', 'label': 'Step-Down Transformer', 'category': 'system', 'role': 'power_transformer', 'src_pivot_bl': [-6.88, 2.6, 0.5], 'target_pivot_bl': [-10.6333, 3.689, 0.5], 'yaw': 240, 'offset': [-0.9513, 0.55, 0.5477], 'serviceStage': 1},
    {'name': 'power_vent', 'sector': 'power', 'label': 'Exhaust Vent Stack', 'category': 'system', 'role': 'power_vent', 'src_pivot_bl': [-7.0, 3.5, 1.5], 'target_pivot_bl': [-9.7939, 3.3429, 1.5], 'yaw': 240, 'offset': [0.1098, 1.4, 0.4098], 'serviceStage': 0},
    {'name': 'power_pipe_a', 'sector': 'power', 'label': 'Coolant Pipe A', 'category': 'system', 'role': 'power_pipe_a', 'src_pivot_bl': [-11.3, 1.42, 1.15], 'target_pivot_bl': [-9.4452, 8.1069, 1.15], 'yaw': 240, 'offset': [0.1505, 1.6, -1.7606], 'serviceStage': 1},
    {'name': 'power_pipe_b', 'sector': 'power', 'label': 'Coolant Pipe B', 'category': 'system', 'role': 'power_pipe_b', 'src_pivot_bl': [-8.85, 2.2, 0.95], 'target_pivot_bl': [-9.9947, 5.5951, 0.95], 'yaw': 240, 'offset': [-0.9245, 1.35, 0.1013], 'serviceStage': 1},
    {'name': 'power_pipe_c', 'sector': 'power', 'label': 'Charge Bus Pipe', 'category': 'system', 'role': 'power_pipe_c', 'src_pivot_bl': [-7.3, 4.1, 1.15], 'target_pivot_bl': [-9.1243, 3.3028, 1.15], 'yaw': 240, 'offset': [-1.0794, 2.25, 0.0696], 'serviceStage': 1},
    {'name': 'power_control', 'sector': 'power', 'label': 'Control Box', 'category': 'village', 'role': 'power_control', 'src_pivot_bl': [-8.55, 1.0, 0.55], 'target_pivot_bl': [-11.1839, 5.9353, 0.55], 'yaw': 240, 'offset': [-0.8196, 0.45, 0.2196], 'serviceStage': 2},
    {'name': 'comms_tower_base', 'sector': 'comms', 'label': 'Uplink Base', 'category': 'structure', 'role': 'comms_tower_base', 'src_pivot_bl': [8.6, 3.9, 0.6], 'target_pivot_bl': [9.2702, 5.35, 0.6], 'yaw': 120, 'offset': [0.0, 0.35, -0.0], 'serviceStage': 0},
    {'name': 'comms_mast', 'sector': 'comms', 'label': 'Uplink Mast', 'category': 'system', 'role': 'comms_mast', 'src_pivot_bl': [8.6, 3.9, 3.2], 'target_pivot_bl': [9.2702, 5.35, 3.2], 'yaw': 120, 'offset': [0.0, 1.25, -0.0], 'serviceStage': 1},
    {'name': 'comms_main_dish', 'sector': 'comms', 'label': 'Main Uplink Dish', 'category': 'system', 'role': 'comms_main_dish', 'src_pivot_bl': [8.45, 3.85, 5.82], 'target_pivot_bl': [9.3885, 5.2451, 5.82], 'yaw': 120, 'offset': [0.2598, 1.7, -0.15], 'serviceStage': 1},
    {'name': 'comms_secondary_dish', 'sector': 'comms', 'label': 'Relay Dish', 'category': 'system', 'role': 'comms_secondary_dish', 'src_pivot_bl': [7.42, 3.62, 5.12], 'target_pivot_bl': [10.1027, 4.4681, 5.12], 'yaw': 120, 'offset': [0.8464, 1.4, 0.666], 'serviceStage': 1},
    {'name': 'comms_relay_a', 'sector': 'comms', 'label': 'Relay Cabinet A', 'category': 'system', 'role': 'comms_relay_a', 'src_pivot_bl': [6.95, 5.15, 0.8], 'target_pivot_bl': [9.0127, 3.2961, 0.8], 'yaw': 120, 'offset': [0.6281, 0.7, 0.3879], 'serviceStage': 0},
    {'name': 'comms_relay_b', 'sector': 'comms', 'label': 'Relay Cabinet B', 'category': 'system', 'role': 'comms_relay_b', 'src_pivot_bl': [10.95, 4.95, 0.8], 'target_pivot_bl': [7.1859, 6.8602, 0.8], 'yaw': 120, 'offset': [-0.6781, 0.8, -0.4745], 'serviceStage': 0},
    {'name': 'comms_blade_a', 'sector': 'comms', 'label': 'Antenna Blade A', 'category': 'system', 'role': 'comms_blade_a', 'src_pivot_bl': [8.86, 3.82, 5.85], 'target_pivot_bl': [9.2095, 5.6152, 5.85], 'yaw': 120, 'offset': [-0.1219, 1.2, -0.9111], 'serviceStage': 1},
    {'name': 'comms_blade_b', 'sector': 'comms', 'label': 'Antenna Blade B', 'category': 'system', 'role': 'comms_blade_b', 'src_pivot_bl': [8.46, 4.2, 5.35], 'target_pivot_bl': [9.0804, 5.0788, 5.35], 'yaw': 120, 'offset': [-0.3946, 1.45, 0.5165], 'serviceStage': 1},
    {'name': 'comms_beacon', 'sector': 'comms', 'label': 'Spire Beacon', 'category': 'system', 'role': 'comms_beacon', 'src_pivot_bl': [8.6, 3.9, 6.65], 'target_pivot_bl': [9.2702, 5.35, 6.65], 'yaw': 120, 'offset': [0.0, 2.15, -0.0], 'serviceStage': 2},
    {'name': 'comms_holo_emitter', 'sector': 'comms', 'label': 'Sky-Board Projector', 'category': 'system', 'role': 'comms_holo_emitter', 'src_pivot_bl': [7.35, 2.05, 1.1], 'target_pivot_bl': [11.4973, 5.1925, 1.1], 'yaw': 120, 'offset': [0.6111, 1.25, -0.6415], 'serviceStage': 0},
    {'name': 'comms_holo_lens', 'sector': 'comms', 'label': 'Projector Lens Array', 'category': 'system', 'role': 'comms_holo_lens', 'src_pivot_bl': [7.35, 2.0, 1.88], 'target_pivot_bl': [11.5406, 5.2175, 1.88], 'yaw': 120, 'offset': [0.7379, 2.1, -0.0219], 'serviceStage': 1},
    {'name': 'fab_hall', 'sector': 'fab', 'label': 'Fabrication Hall', 'category': 'structure', 'role': 'fab_hall', 'src_pivot_bl': [-10.5, -3.9, 1.5], 'target_pivot_bl': [-10.0068, -4.2742, 1.5], 'yaw': 300, 'offset': [-0.2982, 0.42, -0.1165], 'serviceStage': 0},
    {'name': 'fab_roof', 'sector': 'fab', 'label': 'Hall Roof', 'category': 'structure', 'role': 'fab_roof', 'src_pivot_bl': [-10.5, -3.9, 3.12], 'target_pivot_bl': [-10.0068, -4.2742, 3.12], 'yaw': 300, 'offset': [0.0, 0.48, 0.0], 'serviceStage': 0},
    {'name': 'fab_loading_bay', 'sector': 'fab', 'label': 'Loading Bay', 'category': 'structure', 'role': 'fab_loading_bay', 'src_pivot_bl': [-8.6, -3.25, 0.5], 'target_pivot_bl': [-8.4939, -5.5946, 0.5], 'yaw': 300, 'offset': [0.3031, 0.5, -0.175], 'serviceStage': 0},
    {'name': 'fab_conveyor_frame', 'sector': 'fab', 'label': 'Conveyor Frame', 'category': 'system', 'role': 'fab_conveyor_frame', 'src_pivot_bl': [-7.4, -3.25, 0.45], 'target_pivot_bl': [-7.8939, -6.6338, 0.45], 'yaw': 300, 'offset': [-0.2031, 0.7, 0.3482], 'serviceStage': 1},
    {'name': 'fab_conveyor_belt', 'sector': 'fab', 'label': 'Conveyor Belt', 'category': 'system', 'role': 'fab_conveyor_belt', 'src_pivot_bl': [-7.4, -3.25, 0.88], 'target_pivot_bl': [-7.8939, -6.6338, 0.88], 'yaw': 300, 'offset': [-0.1415, 1.15, 0.2549], 'serviceStage': 1},
    {'name': 'fab_press_frame', 'sector': 'fab', 'label': 'Press Frame', 'category': 'system', 'role': 'fab_press_frame', 'src_pivot_bl': [-7.5, -5.2, 1.4], 'target_pivot_bl': [-9.6326, -7.5222, 1.4], 'yaw': 300, 'offset': [-0.2964, 1.25, 0.2866], 'serviceStage': 1},
    {'name': 'fab_press_ram', 'sector': 'fab', 'label': 'Press Ram', 'category': 'system', 'role': 'fab_press_ram', 'src_pivot_bl': [-7.5, -5.2, 1.66], 'target_pivot_bl': [-9.6326, -7.5222, 1.66], 'yaw': 300, 'offset': [-0.358, 1.85, 0.3799], 'serviceStage': 1},
    {'name': 'fab_weld_arm', 'sector': 'fab', 'label': 'Weld Arm', 'category': 'system', 'role': 'fab_weld_arm', 'src_pivot_bl': [-8.45, -4.35, 0.85], 'target_pivot_bl': [-9.3715, -6.2745, 0.85], 'yaw': 300, 'offset': [0.1665, 1.9, -0.2116], 'serviceStage': 1},
    {'name': 'fab_hopper', 'sector': 'fab', 'label': 'Feed Hopper', 'category': 'system', 'role': 'fab_hopper', 'src_pivot_bl': [-8.6, -5.78, 1.0], 'target_pivot_bl': [-10.6849, -6.8596, 1.0], 'yaw': 300, 'offset': [-0.5397, 1.3, -0.0348], 'serviceStage': 1},
    {'name': 'fab_rack_a', 'sector': 'fab', 'label': 'Parts Rack A', 'category': 'system', 'role': 'fab_rack_a', 'src_pivot_bl': [-6.88, -2.3, 1.0], 'target_pivot_bl': [-6.8112, -6.6092, 1.0], 'yaw': 300, 'offset': [-0.1214, 0.8, 0.5897], 'serviceStage': 0},
    {'name': 'fab_rack_b', 'sector': 'fab', 'label': 'Parts Rack B', 'category': 'system', 'role': 'fab_rack_b', 'src_pivot_bl': [-11.3, -5.85, 1.0], 'target_pivot_bl': [-12.0955, -4.5563, 1.0], 'yaw': 300, 'offset': [-0.7129, 0.75, 0.0652], 'serviceStage': 0},
    {'name': 'fab_crane_mast', 'sector': 'fab', 'label': 'Crane Mast', 'category': 'system', 'role': 'fab_crane_mast', 'src_pivot_bl': [-6.75, -3.95, 2.0], 'target_pivot_bl': [-8.1751, -7.5468, 2.0], 'yaw': 300, 'offset': [-0.1281, 1.05, 0.4781], 'serviceStage': 1},
    {'name': 'fab_crane_jib', 'sector': 'fab', 'label': 'Crane Jib', 'category': 'system', 'role': 'fab_crane_jib', 'src_pivot_bl': [-6.75, -3.95, 4.3], 'target_pivot_bl': [-8.1751, -7.5468, 4.3], 'yaw': 300, 'offset': [-0.1147, 1.9, 0.7013], 'serviceStage': 1},
    {'name': 'fab_control_console', 'sector': 'fab', 'label': 'Control Console', 'category': 'system', 'role': 'fab_control_console', 'src_pivot_bl': [-7.85, -2.12, 0.6], 'target_pivot_bl': [-7.1403, -5.6791, 0.6], 'yaw': 300, 'offset': [0.1018, 0.65, 0.5763], 'serviceStage': 2},
    {'name': 'Village_GateArch', 'sector': 'gate', 'label': 'Gate Arch', 'category': 'village', 'role': 'gate_arch', 'src_pivot_bl': [0.45, -3.65, 1.0], 'target_pivot_bl': [0.0, -11.55, 1.0], 'yaw': 0, 'offset': [0.0, 0.5075, 0.6525], 'serviceStage': 0},
    {'name': 'Village_GateLintel', 'sector': 'gate', 'label': 'Gate Lintel', 'category': 'village', 'role': 'gate_lintel', 'src_pivot_bl': [0.45, -3.65, 2.95], 'target_pivot_bl': [0.0, -11.55, 2.95], 'yaw': 0, 'offset': [0.0, 1.479, 0.899], 'serviceStage': 0},
    {'name': 'Village_GateLeaves', 'sector': 'gate', 'label': 'Gate Leaves', 'category': 'village', 'role': 'gate_leaves', 'src_pivot_bl': [0.45, -3.65, 1.0], 'target_pivot_bl': [0.0, -11.55, 1.0], 'yaw': 0, 'offset': [0.0, 2.581, 0.7975], 'serviceStage': 2},
    {'name': 'Village_WatchTower', 'sector': 'gate', 'label': 'Watchtower', 'category': 'village', 'role': 'watchtower', 'src_pivot_bl': [4.25, 2.0, 2.0], 'target_pivot_bl': [-2.05, -9.5, 2.0], 'yaw': 0, 'offset': [0.5075, 0.6525, -0.2175], 'serviceStage': 0},
    {'name': 'gate_signal_pylon', 'sector': 'gate', 'label': 'Signal Pylon', 'category': 'structure', 'role': 'gate_signal_pylon', 'src_pivot_bl': [11.05, -2.55, 1.9], 'target_pivot_bl': [2.35, -9.6, 1.9], 'yaw': 0, 'offset': [0.35, 0.45, 0.15], 'serviceStage': 1},
    {'name': 'gate_barrier_arm', 'sector': 'gate', 'label': 'Barrier Arm', 'category': 'system', 'role': 'gate_barrier_arm', 'src_pivot_bl': [11.12, -3.5, 0.6], 'target_pivot_bl': [2.6, -12.75, 0.6], 'yaw': 0, 'offset': [0.95, 0.55, 0.45], 'serviceStage': 1},
    {'name': 'gate_lamp_a', 'sector': 'gate', 'label': 'Alert Lamp A', 'category': 'village', 'role': 'gate_lamp_a', 'src_pivot_bl': [6.2, -2.15, 1.6], 'target_pivot_bl': [-2.75, -13.5, 1.6], 'yaw': 0, 'offset': [-0.55, 0.55, 0.5], 'serviceStage': 1},
    {'name': 'gate_lamp_b', 'sector': 'gate', 'label': 'Alert Lamp B', 'category': 'village', 'role': 'gate_lamp_b', 'src_pivot_bl': [11.12, -5.72, 1.6], 'target_pivot_bl': [2.75, -13.5, 1.6], 'yaw': 0, 'offset': [0.55, 0.65, 0.5], 'serviceStage': 1},
    {'name': 'gate_drone_pad', 'sector': 'depot', 'label': 'Drone Pad', 'category': 'structure', 'role': 'gate_drone_pad', 'src_pivot_bl': [7.2, -4.95, 0.13], 'target_pivot_bl': [9.4612, -7.0191, 0.13], 'yaw': 60, 'offset': [0.0, 0.3, 0.0], 'serviceStage': 0},
    {'name': 'gate_dock_clamps', 'sector': 'depot', 'label': 'Dock Clamps', 'category': 'system', 'role': 'gate_dock_clamps', 'src_pivot_bl': [7.2, -4.95, 0.3], 'target_pivot_bl': [9.4612, -7.0191, 0.3], 'yaw': 60, 'offset': [0.0, 0.72, 0.0], 'serviceStage': 1},
    {'name': 'gate_cargo_pod_a', 'sector': 'depot', 'label': 'Cargo Pod A', 'category': 'system', 'role': 'gate_cargo_pod_a', 'src_pivot_bl': [9.1, -5.45, 0.55], 'target_pivot_bl': [11.0591, -5.5515, 0.55], 'yaw': 60, 'offset': [0.5147, 0.8, 0.0085], 'serviceStage': 0},
    {'name': 'gate_cargo_pod_b', 'sector': 'depot', 'label': 'Cargo Pod B', 'category': 'system', 'role': 'gate_cargo_pod_b', 'src_pivot_bl': [10.05, -5.45, 0.62], 'target_pivot_bl': [11.5391, -4.7201, 0.62], 'yaw': 60, 'offset': [0.6513, 1.05, -0.0281], 'serviceStage': 0},
    {'name': 'fab_pallet', 'sector': 'depot', 'label': 'Crate Pallet', 'category': 'village', 'role': 'fab_pallet', 'src_pivot_bl': [-10.15, -5.85, 0.35], 'target_pivot_bl': [7.1627, -6.5004, 0.35], 'yaw': 60, 'offset': [0.3379, 0.55, 0.7147], 'serviceStage': 0},
    {'name': 'fab_crates', 'sector': 'depot', 'label': 'Crate Stack', 'category': 'village', 'role': 'fab_crates', 'src_pivot_bl': [-6.9, -6.02, 0.35], 'target_pivot_bl': [7.5645, -5.4044, 0.35], 'yaw': 60, 'offset': [0.7513, 0.5, -0.2013], 'serviceStage': 1},
    {'name': 'depot_turntable', 'sector': 'depot', 'label': 'Cargo Turntable', 'category': 'system', 'role': 'depot_turntable', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [9.6537, -4.1858, 0.0], 'yaw': 60, 'offset': [0.4763, 0.45, 0.275], 'serviceStage': 1},
    {'name': 'depot_transfer_arm', 'sector': 'depot', 'label': 'Transfer Arm', 'category': 'system', 'role': 'depot_transfer_arm', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [8.3859, -4.7817, 0.0], 'yaw': 60, 'offset': [0.6013, 0.85, 0.0585], 'serviceStage': 2},
    {'name': 'depot_beacon', 'sector': 'depot', 'label': 'Depot Beacon', 'category': 'system', 'role': 'depot_beacon', 'src_pivot_bl': [0, 0, 0], 'target_pivot_bl': [9.3627, -2.6898, 0.0], 'yaw': 60, 'offset': [-0.3598, 1.1, 0.0232], 'serviceStage': 1},
]


# ---------------------------------------------------------------- new city geometry builders
def _rb(o, r, a_deg, rad_len, tan_w, h, z, mat, bevel=0.0):
    """Box laid radially at bearing a_deg, radius r (Blender Z-up, Three bearing measured from +z toward +x)."""
    a = rad(a_deg)
    o.append(box(rad_len, tan_w, h, (r * math.sin(a), -r * math.cos(a), z), mat,
                 rot=(0, 0, rad(a_deg - 90)), bevel=bevel))


def _rbo(o, r, a_deg, tan_off, rad_len, tan_w, h, z, mat, bevel=0.0):
    """Radial box shifted tangentially by tan_off (used for road edge lines)."""
    a = rad(a_deg)
    x = r * math.sin(a) + tan_off * math.cos(a)
    y = -r * math.cos(a) + tan_off * math.sin(a)
    o.append(box(rad_len, tan_w, h, (x, y, z), mat, rot=(0, 0, rad(a_deg - 90)), bevel=bevel))


def _tb(o, r, a_deg, tan_len, rad_w, h, z, mat, bevel=0.0):
    """Tangential box (ring markings) at bearing a_deg, radius r."""
    a = rad(a_deg)
    o.append(box(tan_len, rad_w, h, (r * math.sin(a), -r * math.cos(a), z), mat,
                 rot=(0, 0, rad(a_deg)), bevel=bevel))


def build_city_crown():
    """Circular mesa crown r=16.2: local z=0 is the top surface (placed at world y=-0.05); cliff skirt to y=-5.4."""
    o = []
    # mesa top plate + rounded rim lip
    o.append(cyl(16.2, 0.30, (0, 0, -0.15), M['basalt'], 'Z', 72))
    o.append(torus(16.02, 0.09, (0, 0, -0.085), M['steeldark'], 'Z', 72, 5))
    # cliff tiers down to local z=-5.35 (world -5.40)
    o.append(cyl(15.72, 1.45, (0, 0, -1.025), M['basalt'], 'Z', 64))
    o.append(cyl(15.80, 0.10, (0, 0, -0.33), M['dark'], 'Z', 64))
    o.append(cone(12.6, 15.55, 3.60, (0, 0, -3.55), M['basalt'], 64))
    o.append(cyl(15.72, 0.12, (0, 0, -1.80), M['dark'], 'Z', 64))
    # cliff buttress ribs
    for k in range(12):
        a = k * 30 + 15
        _rb(o, 15.15, a, 0.80, 1.25, 2.9, -2.95, M['steeldark'])
        _rb(o, 15.72, a, 0.55, 0.95, 1.15, -0.92, M['dark'])
    # rim panels + alternating red / amber marker lights
    for k in range(12):
        a = k * 30
        mat = M['hazard'] if k % 2 == 0 else M['steeldark']
        _rb(o, 15.92, a, 0.42, 2.30, 0.07, -0.035, mat)
        am = k * 30 + 15
        mm = M['em_red'] if k % 2 == 0 else M['em_amber']
        o.append(sphere(0.06, (15.92 * math.sin(rad(am)), -15.92 * math.cos(rad(am)), -0.005), mm, 6))
    # baked ring road deck in annulus r 2.4..6.9 (1.5 cm proud of the crown top)
    o.append(cyl(6.95, 0.05, (0, 0, -0.01), M['dark'], 'Z', 48))
    # outer + inner edge lines
    for k in range(24):
        _tb(o, 6.70, k * 15, 1.35, 0.10, 0.012, 0.02, M['steel'])
    for k in range(12):
        _tb(o, 2.78, k * 30 + 7.5, 0.95, 0.08, 0.012, 0.02, M['steeldark'])
    # amber centre dashes
    for k in range(24):
        _tb(o, 4.72, k * 15 + 7.5, 0.85, 0.11, 0.014, 0.022, M['em_amber'])
    # six radial gap streets between blocks at half bearings
    for k in range(6):
        a = 30 + k * 60
        _rb(o, 4.78, a, 4.35, 1.40, 0.035, 0.005, M['pad'])
        for s in (-0.66, 0.66):
            _rbo(o, 4.78, a, s, 4.35, 0.07, 0.02, 0.026, M['steel'])
        for rr in (3.30, 4.78, 6.26):
            _rb(o, rr, a, 0.60, 0.12, 0.02, 0.03, M['em_amber'])
    return o


def build_city_hub():
    """Central relay hub r=2.1: local z=0 is the pedestal top (placed at world y=0.02)."""
    o = []
    o.append(cyl(2.10, 0.44, (0, 0, -0.22), M['dark'], 'Z', 48))            # -0.44..0.00
    o.append(torus(2.06, 0.06, (0, 0, -0.04), M['steeldark'], 'Z', 48, 5))  # rim top ~0.02
    o.append(cyl(1.82, 0.08, (0, 0, 0.04), M['graphite'], 'Z', 40))         # deck top 0.08
    o.append(torus(1.62, 0.045, (0, 0, 0.085), M['em_teal'], 'Z', 40, 5))
    o.append(torus(1.28, 0.04, (0, 0, 0.09), M['em_red'], 'Z', 36, 5))
    o.append(torus(0.98, 0.05, (0, 0, 0.10), M['steel'], 'Z', 32, 5))
    o.append(torus(0.60, 0.04, (0, 0, 0.12), M['hazard'], 'Z', 28, 5))
    # six spoke nodes + relay pods aligned with the bridges
    for k in range(6):
        a = k * 60
        _rb(o, 1.06, a, 0.92, 0.10, 0.035, 0.095, M['steeldark'])
        _rb(o, 1.74, a, 0.34, 0.40, 0.14, 0.10, M['dark'])
        _rb(o, 1.74, a, 0.20, 0.26, 0.03, 0.18, M['em_teal'])
        _rb(o, 1.96, a, 0.22, 0.50, 0.08, 0.06, M['steeldark'])
    # emitter core
    o.append(cyl(0.46, 0.50, (0, 0, 0.34), M['graphite'], 'Z', 20))
    o.append(cyl(0.47, 0.10, (0, 0, 0.38), M['em_red'], 'Z', 20))
    o.append(torus(0.46, 0.04, (0, 0, 0.59), M['steel'], 'Z', 20, 5))
    o.append(cone(0.40, 0.16, 0.22, (0, 0, 0.71), M['steeldark'], 16))
    o.append(cyl(0.10, 0.16, (0, 0, 0.88), M['steel'], 'Z', 10))
    o.append(sphere(0.09, (0, 0, 1.00), M['em_redhot'], 8))
    for k in range(4):
        a = k * 90 + 45
        x, y = math.cos(rad(a)) * 0.34, math.sin(rad(a)) * 0.34
        o.append(tube((x, y, 0.10), (x, y, 0.60), 0.03, M['steel'], 6))
    return o


def build_city_bridge():
    """Service bridge slab in block-local radial frame: length 5.9 m (r 5.0 +/- 2.95), width 1.3, top local z=0 (world y=0.02)."""
    o = []
    o.append(box(1.30, 5.90, 0.10, (0, 0, -0.05), M['dark'], bevel=0.02))
    o.append(box(1.06, 5.62, 0.02, (0, 0, 0.005), M['graphite']))
    for sx in (-1, 1):
        o.append(bar(0.10, 5.86, 0.05, (sx * 0.60, 0, 0.005), M['steel']))
        o.append(box(0.14, 0.16, 0.14, (sx * 0.60, -2.88, -0.04), M['steeldark'], bevel=0.015))
        o.append(box(0.14, 0.16, 0.14, (sx * 0.60, 2.88, -0.04), M['steeldark'], bevel=0.015))
    for k in range(5):
        o.append(bar(0.12, 0.44, 0.014, (0, -2.32 + k * 1.16, 0.02), M['em_teal']))
    o.append(sphere(0.045, (0, -2.86, 0.04), M['em_red'], 6))
    o.append(sphere(0.045, (0, 2.86, 0.04), M['em_red'], 6))
    return o


def build_terrace():
    """Block terrace slab 7.2 tangential x 6.2 radial x 0.16, top local z=0 (world y=0.0), hazard curb edges."""
    o = []
    o.append(box(7.2, 6.2, 0.16, (0, 0, -0.08), M['dark'], bevel=0.03))
    # edge bands on the slab faces (front = -Y Blender = outward +z)
    o.append(box(6.7, 5.7, 0.008, (0, 0, 0.0), M['tile']))
    o.append(bar(6.4, 0.05, 0.075, (0, -3.115, -0.055), M['hazard']))
    o.append(bar(6.4, 0.05, 0.06, (0, 3.115, -0.05), M['rim']))
    for sx in (-1, 1):
        o.append(bar(0.05, 5.5, 0.06, (sx * 3.615, 0, -0.05), M['rim']))
    # raised corner curbs with amber caps
    for sx in (-1, 1):
        for sy in (-1, 1):
            o.append(box(0.52, 0.52, 0.11, (sx * 3.30, sy * 2.80, 0.015), M['graphite'], bevel=0.02))
            o.append(bar(0.20, 0.20, 0.02, (sx * 3.30, sy * 2.80, 0.08), M['em_amber']))
    # hazard chevrons along the outer deck edge + teal inner nodes
    for cx in (-2.35, -1.15, 1.15, 2.35):
        o.append(bar(0.42, 0.11, 0.016, (cx, -2.93, 0.004), M['hazard'], rot=(0, 0, rad(30 if cx > 0 else -30))))
    for cx in (-0.6, 0.6):
        o.append(bar(0.22, 0.22, 0.016, (cx, 2.86, 0.004), M['em_teal']))
    return o


def build_depot_turntable():
    """Cargo turntable for the depot (built at local origin, base bottom z=0)."""
    o = []
    o.append(cyl(1.02, 0.12, (0, 0, 0.06), M['dark'], 'Z', 28, 0.02))
    o.append(torus(0.99, 0.035, (0, 0, 0.125), M['hazard'], 'Z', 28, 4))
    o.append(cyl(0.94, 0.10, (0, 0, 0.17), M['graphite'], 'Z', 28))
    o.append(torus(0.93, 0.04, (0, 0, 0.225), M['steel'], 'Z', 28, 4))
    o.append(cyl(0.74, 0.05, (0, 0, 0.245), M['steeldark'], 'Z', 24))
    o.append(torus(0.55, 0.03, (0, 0, 0.275), M['em_teal'], 'Z', 24, 4))
    o.append(torus(0.28, 0.025, (0, 0, 0.285), M['em_red'], 'Z', 20, 4))
    o.append(cyl(0.12, 0.10, (0, 0, 0.31), M['steel'], 'Z', 12))
    for k in range(4):
        a = k * 90
        o.append(bar(0.55, 0.085, 0.022, (0.42 * math.cos(rad(a)), 0.42 * math.sin(rad(a)), 0.279), M['steel'], rot=(0, 0, rad(a))))
        am = k * 90 + 45
        px, py = 0.84 * math.cos(rad(am)), 0.84 * math.sin(rad(am))
        o.append(box(0.17, 0.17, 0.07, (px, py, 0.255), M['dark'], rot=(0, 0, rad(am)), bevel=0.012))
        o.append(sphere(0.032, (px, py, 0.305), M['em_amber'], 6))
    return o


def build_depot_transfer_arm():
    """Depot transfer arm: pedestal + rising boom + gripper (built at local origin, base bottom z=0)."""
    o = []
    o.append(box(0.66, 0.66, 0.12, (0, 0, 0.06), M['dark'], bevel=0.025))
    o.append(bar(0.50, 0.05, 0.05, (0, -0.33, 0.08), M['hazard']))
    o.append(box(0.42, 0.42, 0.86, (0, 0, 0.52), M['graphite'], bevel=0.03, segments=2))
    o.append(box(0.50, 0.50, 0.08, (0, 0, 0.99), M['steeldark'], bevel=0.02))
    o.append(cyl(0.17, 0.36, (0, 0, 1.14), M['steeldark'], 'X', 12, 0.02))
    o.append(torus(0.175, 0.025, (0.17, 0, 1.14), M['em_red'], 'X', 14, 4))
    o.append(torus(0.175, 0.025, (-0.17, 0, 1.14), M['em_red'], 'X', 14, 4))
    tilt = (0, rad(-12), 0)
    o.append(box(1.58, 0.20, 0.22, (0.66, 0, 1.36), M['graphite'], rot=tilt, bevel=0.03, segments=2))
    o.append(bar(1.36, 0.045, 0.05, (0.66, 0, 1.478), M['hazard'], rot=tilt))
    o.append(bar(0.52, 0.03, 0.055, (0.22, -0.106, 1.36), M['em_amber'], rot=tilt))
    o.append(box(0.30, 0.34, 0.28, (-0.27, 0, 1.20), M['dark'], bevel=0.025))
    o.append(box(0.28, 0.30, 0.32, (1.44, 0, 1.52), M['steeldark'], bevel=0.025))
    o.append(torus(0.135, 0.022, (1.44, -0.16, 1.53), M['em_red'], 'Y', 14, 4))
    o.append(tube((1.44, 0, 1.38), (1.44, 0, 1.14), 0.038, M['steel'], 8))
    o.append(box(0.28, 0.28, 0.12, (1.44, 0, 1.08), M['dark'], bevel=0.02))
    for sx in (-1, 1):
        o.append(box(0.07, 0.09, 0.26, (1.44 + sx * 0.11, 0, 0.93), M['steeldark'], rot=(0, rad(-sx * 10), 0), bevel=0.012))
        o.append(sphere(0.03, (1.44 + sx * 0.085, 0, 0.80), M['em_redhot'], 6))
    o += pipe_run([(0.06, 0.08, 1.26), (0.80, 0.10, 1.50), (1.34, 0.06, 1.58)], 0.024, M['rubber'], 6)
    o.append(sphere(0.04, (-0.27, 0, 1.37), M['em_amber'], 6))
    return o


def build_depot_beacon():
    """Depot beacon mast: 2.6 m pole with amber/red lamp head (built at local origin, base bottom z=0)."""
    o = []
    o.append(box(0.46, 0.46, 0.14, (0, 0, 0.07), M['dark'], bevel=0.025))
    o.append(bar(0.40, 0.05, 0.05, (0, -0.235, 0.16), M['hazard']))
    o.append(cyl(0.075, 2.05, (0, 0, 1.17), M['steeldark'], 'Z', 10))
    for zz in (0.55, 1.25, 1.95):
        o.append(torus(0.085, 0.025, (0, 0, zz), M['steel'], 'Z', 10, 4))
    o.append(bar(0.035, 0.035, 1.05, (0.085, 0, 1.25), M['em_red']))
    o.append(box(0.30, 0.06, 0.18, (0, -0.09, 1.66), M['dark'], bevel=0.015))
    o.append(bar(0.20, 0.025, 0.05, (0, -0.125, 1.68), M['em_teal']))
    o.append(box(0.34, 0.34, 0.14, (0, 0, 2.26), M['dark'], bevel=0.02))
    o.append(torus(0.125, 0.025, (0, 0, 2.35), M['em_red'], 'Z', 12, 4))
    o.append(sphere(0.115, (0, 0, 2.45), M['em_amber'], 8))
    o.append(sphere(0.05, (0, 0, 2.59), M['em_redhot'], 6))
    return o


NEW_CITY_BUILDERS = {
    'city_crown': build_city_crown, 'city_hub': build_city_hub,
    'city_bridge_gate': build_city_bridge, 'city_bridge_depot': build_city_bridge,
    'city_bridge_comms': build_city_bridge, 'city_bridge_core': build_city_bridge,
    'city_bridge_power': build_city_bridge, 'city_bridge_fab': build_city_bridge,
    'core_terrace': build_terrace, 'power_terrace': build_terrace, 'comms_terrace': build_terrace,
    'fab_terrace': build_terrace, 'gate_terrace': build_terrace, 'depot_terrace': build_terrace,
    'depot_turntable': build_depot_turntable, 'depot_transfer_arm': build_depot_transfer_arm,
    'depot_beacon': build_depot_beacon,
}

# Retained Phase A builders (geometry untouched; Phase A V2 parts keep their original bevel policy, V3 parts use 'city')
V2_GROUP = {
    'Bunker_Hull', 'Bunker_RoofHatch', 'Bunker_TowerCap', 'Bunker_Core', 'Bunker_CoreRings',
    'Bunker_PowerCell', 'Bunker_PowerCellA', 'Bunker_PowerCellB', 'Bunker_CommsArray',
    'Bunker_CommsDish', 'Bunker_CommsBlade', 'Bunker_Counter', 'Bunker_Shutter', 'Bunker_Canopy',
    'Bunker_CanopyFrame', 'Bunker_CanopyWings', 'Bunker_VentStack', 'Bunker_VentCap',
    'Bunker_CableRig', 'Bunker_CableTray', 'Village_GateArch', 'Village_GateLintel',
    'Village_GateLeaves', 'Village_WatchTower',
}
EXISTING_CITY_BUILDERS = {
    # V2 core
    'Bunker_Hull': build_hull, 'Bunker_RoofHatch': build_roof_hatch, 'Bunker_TowerCap': build_tower_cap,
    'Bunker_Core': build_core, 'Bunker_CoreRings': build_core_rings, 'Bunker_PowerCell': build_power_cell,
    'Bunker_PowerCellA': build_power_cell_a, 'Bunker_PowerCellB': build_power_cell_b,
    'Bunker_CommsArray': build_comms, 'Bunker_CommsDish': build_comms_dish, 'Bunker_CommsBlade': build_comms_blade,
    'Bunker_Counter': build_counter, 'Bunker_Shutter': build_shutter, 'Bunker_Canopy': build_canopy,
    'Bunker_CanopyFrame': build_canopy_frame, 'Bunker_CanopyWings': build_canopy_wings,
    'Bunker_VentStack': build_vent_stack, 'Bunker_VentCap': build_vent_cap, 'Bunker_CableRig': build_cable_rig,
    'Bunker_CableTray': build_cable_tray,
    # V2 gate
    'Village_GateArch': build_gate, 'Village_GateLintel': build_gate_lintel, 'Village_GateLeaves': build_gate_leaves,
    'Village_WatchTower': build_watchtower,
    # V3 power
    'power_chiller': _power_chiller, 'power_tank_a': lambda: _power_tank(-11.1, 1.42),
    'power_tank_b': lambda: _power_tank(-9.95, 1.42), 'power_tank_c': _power_tank_c,
    'power_pump': _power_pump, 'power_turbine': _power_turbine, 'power_valves': _power_valves,
    'power_substation': _power_substation, 'power_transformer': _power_transformer, 'power_vent': _power_vent,
    'power_pipe_a': _power_pipe_a, 'power_pipe_b': _power_pipe_b, 'power_pipe_c': _power_pipe_c,
    'power_control': _power_control,
    # V3 comms
    'comms_tower_base': _comms_tower_base, 'comms_mast': _comms_mast, 'comms_main_dish': _comms_main_dish,
    'comms_secondary_dish': _comms_secondary_dish, 'comms_relay_a': lambda: _comms_relay('a'),
    'comms_relay_b': lambda: _comms_relay('b'), 'comms_blade_a': lambda: _comms_blade('a'),
    'comms_blade_b': lambda: _comms_blade('b'), 'comms_beacon': _comms_beacon,
    'comms_holo_emitter': _comms_holo_emitter, 'comms_holo_lens': _comms_holo_lens,
    # V3 fab
    'fab_hall': _fab_hall, 'fab_roof': _fab_roof, 'fab_loading_bay': _fab_loading_bay,
    'fab_conveyor_frame': _fab_conveyor_frame, 'fab_conveyor_belt': _fab_conveyor_belt,
    'fab_press_frame': _fab_press_frame, 'fab_press_ram': _fab_press_ram, 'fab_weld_arm': _fab_weld_arm,
    'fab_hopper': _fab_hopper, 'fab_rack_a': _fab_rack_a, 'fab_rack_b': _fab_rack_b,
    'fab_crane_mast': _fab_crane_mast, 'fab_crane_jib': _fab_crane_jib,
    'fab_control_console': _fab_control_console,
    # V3 depot (reused from gate / fab)
    'gate_drone_pad': _gate_drone_pad, 'gate_dock_clamps': _gate_dock_clamps,
    'gate_cargo_pod_a': lambda: _gate_cargo_pod('a'), 'gate_cargo_pod_b': lambda: _gate_cargo_pod('b'),
    'fab_pallet': _fab_pallet, 'fab_crates': _fab_crates,
    # V3 gate
    'gate_signal_pylon': _gate_signal_pylon, 'gate_barrier_arm': _gate_barrier_arm,
    'gate_lamp_a': lambda: _gate_lamp('a'), 'gate_lamp_b': lambda: _gate_lamp('b'),
}

PARTS = []


def make_part_city(rec, objs):
    """Join a part's geometry, re-origin at src_pivot, yaw it into its block frame, place at target_pivot and record it."""
    objs = [o for o in objs if o is not None]
    if not objs:
        raise RuntimeError('no geometry for ' + rec['name'])
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = rec['name']
    obj.data.name = rec['name'] + '_mesh'
    bpy.context.scene.cursor.location = rec['src_pivot_bl']
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.origin_set(type='ORIGIN_CURSOR')
    yaw = rec['yaw']
    if yaw % 360 != 0:
        rot = Matrix.Rotation(math.radians(yaw), 3, 'Z')
        for v in obj.data.vertices:
            v.co = rot @ v.co
    obj.location = rec['target_pivot_bl']
    obj['part_sector'] = rec['sector']
    obj['part_role'] = rec['role']
    obj['part_service_stage'] = rec['serviceStage']
    obj['explode_offset_three'] = json.dumps(rec['offset'])
    tx, ty, tz = rec['target_pivot_bl']
    original = [round(tx, 4), round(tz, 4), round(-ty, 4)]
    offset = [round(v, 4) for v in rec['offset']]
    exploded = [round(original[i] + offset[i], 4) for i in range(3)]
    out = {
        'name': rec['name'], 'label': rec['label'], 'category': rec['category'], 'sector': rec['sector'],
        'role': rec['role'], 'original': original, 'explodeOffset': offset, 'exploded': exploded,
        'serviceStage': rec['serviceStage'],
    }
    PARTS.append(out)
    tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    print('part %-22s sector %-6s yaw %3d tris %6d mats %d' % (rec['name'], rec['sector'], rec['yaw'], tris, len(obj.data.materials)))
    return obj


for _rec in CITY_PLAN:
    if _rec['name'] in NEW_CITY_BUILDERS:
        BEVEL_POLICY = None
        _objs = NEW_CITY_BUILDERS[_rec['name']]()
    else:
        BEVEL_POLICY = None if _rec['name'] in V2_GROUP else 'city'
        _objs = EXISTING_CITY_BUILDERS[_rec['name']]()
    make_part_city(_rec, _objs)
BEVEL_POLICY = None

total_tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in bpy.data.objects if o.type == 'MESH')
print('parts', len(PARTS), 'objects', len(bpy.data.objects), 'tris', total_tris, 'materials', len(bpy.data.materials))

# ---------------------------------------------------------------- export raw GLB
bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(
    filepath=OUT_RAW,
    export_format='GLB',
    use_selection=False,
    export_apply=True,
    export_yup=True,
    export_extras=True,
    export_cameras=False,
    export_lights=False,
    export_animations=False,
)

# ---------------------------------------------------------------- manifest (schema foundry-city-parts/2)
now = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
used_mats = sorted({m.name for o in bpy.data.objects if o.type == 'MESH' for m in o.data.materials if m})
manifest = {
    'schema': 'foundry-city-parts/2',
    'coordinate_system': 'three-y-up-meters',
    'generated_at': now,
    'source_snapshot': 'public/data/foundry-snapshot.json',
    'model': {'file': 'models/foundry-city.glb', 'raw': 'model-src/foundry-city.raw.glb',
              'node_count': len(PARTS), 'material_count': len(used_mats), 'materials': used_mats,
              'pulse_materials': [m for m in used_mats if m.startswith('M_Emissive_Red')]},
    'part_count': len(PARTS),
    'sector_counts': {sid: sum(1 for p in PARTS if p['sector'] == sid) for sid in CITY_SECTOR_ORDER},
    'city': {'crown_radius': 16.2, 'block_ring_radius': 11.0, 'hub_radius': 2.1},
    'sectors': SECTOR_META,
    'parts': PARTS,
}
with open(OUT_MANIFEST, 'w', encoding='utf-8') as f:
    json.dump(manifest, f, indent=2, ensure_ascii=False)
    f.write('\n')
print('wrote', OUT_RAW, os.path.getsize(OUT_RAW), 'bytes')
print('wrote', OUT_MANIFEST, len(PARTS), 'parts')


# ---------------------------------------------------------------- optional QA render (assembled + exploded, same camera)
def _render_view(out_path, cam_loc, cam_target, lens=36, res=(1440, 900)):
    bpy.ops.object.camera_add(location=cam_loc)
    cam = bpy.context.active_object
    cam.data.lens = lens
    cam.data.sensor_width = 36
    cam.data.clip_start = 0.1
    cam.data.clip_end = 600
    d = Vector(cam_target) - Vector(cam_loc)
    cam.rotation_mode = 'QUATERNION'
    cam.rotation_quaternion = d.to_track_quat('-Z', 'Y')
    scene.camera = cam
    scene.render.resolution_x, scene.render.resolution_y = res
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    scene.render.filepath = out_path
    for eng in ('BLENDER_EEVEE_NEXT', 'BLENDER_EEVEE', 'CYCLES'):
        try:
            scene.render.engine = eng
        except Exception:
            continue
        if eng == 'CYCLES':
            scene.cycles.device = 'CPU'
            scene.cycles.samples = 32
            scene.cycles.use_denoising = True
        try:
            bpy.ops.render.render(write_still=True)
            print('rendered', out_path, 'with', eng)
            bpy.data.objects.remove(cam, do_unlink=True)
            return True
        except Exception as exc:
            print('render engine', eng, 'failed:', exc)
    bpy.data.objects.remove(cam, do_unlink=True)
    print('render skipped for', out_path)
    return False


if PREVIEW:
    try:
        floor_mat = material('M_PreviewFloor', '#07080a', 0.15, 0.65)
        bpy.ops.mesh.primitive_plane_add(size=500, location=(0, 0, -5.42))
        bpy.context.active_object.data.materials.append(floor_mat)

        world = bpy.data.worlds.new('PreviewWorld') if not bpy.data.worlds else bpy.data.worlds[0]
        scene.world = world
        world.use_nodes = True
        bg = world.node_tree.nodes.get('Background')
        bg.inputs[0].default_value = (0.014, 0.017, 0.024, 1)
        bg.inputs[1].default_value = 1.05

        def add_area(loc, target, energy, color, size):
            bpy.ops.object.light_add(type='AREA', location=loc)
            lt = bpy.context.active_object
            lt.data.energy = energy
            lt.data.color = color
            lt.data.size = size
            d = Vector(target) - Vector(loc)
            lt.rotation_mode = 'QUATERNION'
            lt.rotation_quaternion = d.to_track_quat('-Z', 'Y')

        # Blender = (three.x, -three.z, three.y)
        add_area((30.0, -55.0, 55.0), (0.0, 0.0, 2.0), 110000, (1.0, 0.94, 0.88), 42)
        add_area((-42.0, -24.0, 34.0), (-2.0, 0.0, 2.0), 52000, (0.72, 0.84, 1.0), 40)
        add_area((10.0, 36.0, 30.0), (0.0, 2.0, 3.0), 40000, (1.0, 0.26, 0.30), 30)
        add_area((0.0, 0.0, 62.0), (0.0, 0.0, 0.5), 24000, (0.80, 0.88, 0.95), 50)
        add_area((-6.0, -62.0, 12.0), (0.0, 1.0, 1.0), 22000, (0.82, 0.88, 1.0), 36)

        scene.render.film_transparent = False
        scene.render.image_settings.color_mode = 'RGB'
        scene.view_settings.view_transform = 'AgX' if 'AgX' in [i.identifier for i in scene.view_settings.bl_rna.properties['view_transform'].enum_items] else 'Standard'
        scene.view_settings.look = 'AgX - Medium High Contrast' if scene.view_settings.view_transform == 'AgX' else 'None'
        scene.view_settings.exposure = 0.45

        # planned integration camera: Three position (5, 16, 55), target (0, 3, -0.5)
        CAM = ((5.0, -55.0, 16.0), (0.0, 0.5, 3.0), 36)
        out_dir = os.path.dirname(os.path.abspath(PREVIEW))
        _render_view(PREVIEW, CAM[0], CAM[1], lens=CAM[2], res=(1440, 900))
        assembled = os.path.join(out_dir, 'v3b-model-assembled.png')
        if os.path.abspath(assembled) != os.path.abspath(PREVIEW):
            import shutil
            shutil.copyfile(PREVIEW, assembled)
            print('copied preview ->', assembled)
        # explode every part by its manifest offset (Three [x,y,z] -> Blender [x,-z,y])
        for rec in PARTS:
            obj = bpy.data.objects.get(rec['name'])
            if obj is not None:
                ox, oy, oz = rec['explodeOffset']
                obj.location = obj.location + Vector((ox, -oz, oy))
        exploded = os.path.join(out_dir, 'v3b-model-exploded.png')
        _render_view(exploded, CAM[0], CAM[1], lens=CAM[2], res=(1440, 900))
    except Exception as exc:
        print('preview render error (ignored):', exc)
