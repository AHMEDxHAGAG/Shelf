"""Build the single Shelf reader and a two-pose sample in Blender 5.3.
Run blender -b --factory-startup -P art/reader/build.py from the repository.
"""
from math import sin, cos, pi, copysign, radians
from pathlib import Path
import bpy
from mathutils import Vector

out = Path(__file__).resolve().parent
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 30
scene.frame_start, scene.frame_end = 0, 144
bpy.context.preferences.filepaths.save_version = 0
keys = [(0,0,0,0),(10,0,0,0),(17,.12,0,0),(24,1,0,0),(34,1,0,0),
        (45,0,0,0),(60,0,1,0),(74,0,1,0),(84,0,1,1),(91,0,1,1),(105,0,1,0)]
WALK_START, WALK_LEN = 120, 24
WALK_END = WALK_START + WALK_LEN
for f,name in [(0,'Browse'), (24,'Reach'), (45,'End browse'), (60,'Read'), (84,'Look down'), (105,'End read'), (WALK_START,'Walk'), (WALK_END,'End walk')]:
    scene.timeline_markers.new(name, frame=f)

def walk_weights(frame):
    u = (frame - WALK_START) / (WALK_LEN / 4)
    q = int(u) % 4
    frac = u - int(u)
    s = .5 - .5 * cos(pi * frac)
    w = [0., 0., 0., 0.]
    w[q] = 1. - s
    w[(q + 1) % 4] = s
    return w

def blend_vec(poses, w):
    return tuple(sum(w[i] * poses[i][c] for i in range(4)) for c in range(3))

# 4 cardinal walk poses (q=0: L heel-strike / R push-off, q=1: L mid-stance / R swing-pass,
# q=2: R heel-strike / L push-off, q=3: R mid-stance / L swing-pass).
COAT_WALK_POS = [(0.008,-0.006,0.594), (-0.014,0.0,0.628), (-0.008,-0.006,0.594), (0.014,0.0,0.628)]
COAT_WALK_ROT = [(0.045,-0.022,-0.085), (0.028,0.026,0.0), (0.045,0.022,0.085), (0.028,-0.026,0.0)]
HEAD_WALK_POS = [(0.0,-0.018,0.670)] * 4
HEAD_WALK_ROT = [(-0.025,0.022,0.085), (-0.010,-0.020,0.0), (-0.025,-0.022,-0.085), (-0.010,0.020,0.0)]

def leg_walk_phase(side, phase):
    # phase: 0=heel-strike, 1=mid-stance, 2=push-off, 3=swing-pass
    if phase == 0:
        return ((0.086*side,-0.048,0.515), (0.084*side,-0.098,0.358), (0.085*side,-0.135,0.225), (0.093*side,-0.175,0.092), (-0.24,0.0,side*0.08))
    if phase == 1:
        return ((0.088*side,-0.005,0.525), (0.084*side,-0.020,0.362), (0.084*side,-0.018,0.222), (0.093*side,-0.017,0.080), (0.0,0.0,side*0.10))
    if phase == 2:
        return ((0.086*side,0.032,0.505), (0.084*side,0.048,0.342), (0.084*side,0.096,0.228), (0.093*side,0.145,0.114), (0.34,0.0,side*0.10))
    return ((0.088*side,-0.055,0.535), (0.084*side,-0.125,0.398), (0.084*side,-0.050,0.285), (0.093*side,0.022,0.172), (0.16,0.0,side*0.08))

def arm_walk_phase(side, phase):
    # contralateral to leg: 0=swung forward, 1=passing back, 2=swung back, 3=passing forward
    if phase == 0:
        return ((0.101*side,-0.035,0.942), (0.214*side,-0.052,0.880), (0.248*side,-0.095,0.742), (0.205*side,-0.275,0.652))
    if phase == 1:
        return ((0.101*side,-0.019,0.964), (0.224*side,-0.012,0.940), (0.259*side,-0.008,0.748), (0.214*side,-0.140,0.596))
    if phase == 2:
        return ((0.101*side,0.004,0.942), (0.222*side,0.055,0.892), (0.256*side,0.118,0.752), (0.222*side,0.068,0.608))
    return ((0.101*side,-0.019,0.964), (0.222*side,-0.014,0.940), (0.256*side,-0.012,0.748), (0.210*side,-0.148,0.598))

def color(code):
    return tuple(((int(code[i:i+2],16)/255+.055)/1.055)**2.4 for i in (0,2,4))+(1.,)

def mat(name, code, metallic=0.):
    m=bpy.data.materials.new(name)
    m.diffuse_color=color(code)
    m.use_nodes=True
    bs=m.node_tree.nodes.get('Principled BSDF')
    bs.inputs['Base Color'].default_value=m.diffuse_color
    bs.inputs['Roughness'].default_value=.68
    bs.inputs['Metallic'].default_value=metallic
    return m

ink=mat('Ink','160C0E')
ivory=mat('Porcelain','FCF9F4')
pine=mat('BottleGreen','166052')
dark=mat('Ribbing','0E3935')
gold=mat('Brass','F1B854',.38)
rust=mat('Saffron','E49235')
denim=mat('Flannel','303040')
leather=mat('Cordovan','6B3026')
paper=mat('Paper','FFE3B2')
cloth=mat('BookCloth','9E3330')
face=mat('ProfileFace','FFFFFF')

# Original sample profile graphic. The whole image is replaceable at runtime.
def sample_avatar(n=256, alternate=False):
    im=bpy.data.images.new('SampleCat' if alternate else 'SampleFox',n,n,alpha=False)
    pixels=[]
    for j in range(n):
        for i in range(n):
            x,y=abs((i+.5)*2/n-1),(j+.5)*2/n-1
            c='247583' if y<.35 else '205D70'
            if i < n//2 and (x-.59)**2+(y-.47)**2 < .023: c='FFD188'
            if y<-.55+x*.42: c='1B474D'
            if y<-.61 and x<.46: c='E26B34'
            if .08<y<.69 and abs(x-.43-y*.13)<.34*(.69-y): c='F5853D'
            if .10<y<.54 and abs(x-.43-y*.13)<.24*(.54-y): c='572839'
            if x<.64 and -.65+.57*x<y<.44-.78*x*x:
                c='F47A32'
                if y<-.40+.92*x or x<.075-.24*y: c='FFF1D1'
                if (x-.261)**2+(y+.031)**2<.0038: c='201625'
                if (x-.24)**2+(y+.013)**2<.00035: c='FFFFFF'
                if (x/.104)**2+((y+.364)/.078)**2<1: c='201625'
            if alternate:
                c='DC995D' if y<.32 else 'F9C470'
                if (x/.60)**2+((y+.1)/.55)**2<1 or (.1<y<.64 and abs(x-.4-y*.15)<.54*(.64-y)) or (y<-.46 and x<.41):
                    c='22243C'
                    if ((x-.24)/.124)**2+((y+.012)/.145)**2<1:
                        c='FFD35E' if abs(x-.24)>.037 else '181323'
                    if y<-.48 and y>-.58: c='B44A44'
                    if abs(x)<.07 and -.22+abs(x)<y<-.15: c='FFA790'
                    if (x-.18)**2+(y-.05)**2<.0006: c='FFF4E7'
            pixels.extend([int(c[k:k+2],16)/255 for k in (0,2,4)]+[1.])
    im.pixels.foreach_set(pixels)
    im.pack()
    return im

tex=face.node_tree.nodes.new('ShaderNodeTexImage')
tex.image=sample_avatar()
face.node_tree.links.new(tex.outputs['Color'],face.node_tree.nodes.get('Principled BSDF').inputs['Base Color'])

def obj(name,parent=None,data=None):
    o=bpy.data.objects.new(name,data)
    scene.collection.objects.link(o)
    o.parent=parent
    if data is None: o.empty_display_size=.025
    return o

def mesh(name,parent,m,v,f,smooth=True):
    data=bpy.data.meshes.new(name)
    data.from_pydata(v,[],f)
    data.materials.append(m)
    data.update()
    for p in data.polygons: p.use_smooth=smooth
    return obj(name,parent,data)

def solid(name,parent,m,pos,sc,bevel=None,rot=(0,0,0)):
    if bevel is None:
        bpy.ops.mesh.primitive_uv_sphere_add(segments=16,ring_count=10)
    else:
        bpy.ops.mesh.primitive_cube_add(size=2)
    o=bpy.context.object
    o.name=name
    o.scale=sc
    bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    if bevel:
        mod=o.modifiers.new('Soft edge','BEVEL')
        mod.width=bevel
        mod.segments=3
        bpy.ops.object.modifier_apply(modifier=mod.name)
    for p in o.data.polygons: p.use_smooth=bevel is None or p.area<.001
    o.parent=parent
    o.location=pos
    o.rotation_euler=rot
    o.data.materials.append(m)
    return o

def rings(count,rows):
    return [(i*count+j,i*count+(j+1)%count,(i+1)*count+(j+1)%count,(i+1)*count+j)
            for i in range(rows-1) for j in range(count)]

def signed(x,p):
    return copysign(abs(x)**p,x)

def lathe(name,parent,m,rows,p=.8,n=32):
    v=[(x*signed(cos(t*2*pi/n),p),y*signed(sin(t*2*pi/n),p),z) for z,x,y in rows for t in range(n)]
    return mesh(name,parent,m,v,rings(n,len(rows))+[tuple(reversed(range(n))),tuple(range(len(v)-n,len(v)))])

def animate(o,fn,walk_pos=None,walk_rot=None):
    for frame,reach,sit,nod in keys:
        pos,rot=fn(reach,sit,nod)
        o.location=pos
        o.rotation_euler=rot
        for path in ('location','rotation_euler'): o.keyframe_insert(data_path=path,frame=frame)
    if walk_pos is not None:
        rots = walk_rot if walk_rot is not None else [(0.,0.,0.)]*4
        for frame in range(WALK_START, WALK_END + 1):
            w = walk_weights(frame)
            o.location = blend_vec(walk_pos, w)
            o.rotation_euler = blend_vec(rots, w)
            for path in ('location','rotation_euler'): o.keyframe_insert(data_path=path,frame=frame)

root=obj('ShelfReader')
root['fps']=30
root['browseFrames']=[0,45]
root['readFrames']=[60,105]
root['walkFrames']=[WALK_START,WALK_END]
body=obj('Coat',root)
animate(body,lambda r,s,d: ((0,-.014*r,.61-.18*s),(.045*r+.06*s,0,0)), COAT_WALK_POS, COAT_WALK_ROT)
lathe('Cardigan',body,pine,[(0,.138,.092),(.025,.169,.106),(.31,.153,.106),(.38,.141,.10),(.414,.087,.073)])
lathe('Hem',body,dark,[(.008,.164,.106),(.015,.172,.111),(.044,.171,.112),(.049,.165,.108)])
lathe('Collar',body,rust,[(.346,.144,.11),(.369,.162,.12),(.412,.153,.117),(.43,.103,.083)])
solid('Placket',body,dark,(0,-.107,.197),(.012,.008,.153),.005)
for i in range(3):
    solid('Button',body,gold,(0,-.119,.108+.087*i),(.012,.006,.012))
solid('Pocket',body,dark,(-.089,-.097,.148),(.043,.01,.047),.01)
solid('Bookmark',body,rust,(-.09,-.109,.183),(.014,.004,.025),.003)
head=obj('Head',body)
animate(head,lambda r,s,d: ((0,-.018,.670),(.02+.18*s+.074*d-.061*r,.047-.095*r,.10+.33*r)), HEAD_WALK_POS, HEAD_WALK_ROT)
# Slim circular medallion head with crisp dark ink outline and circular portrait face, facing local -Y.
def panel(name,m,profiles,uv=False,uv_diameter=.440):
    n=64
    v=[(u*cos(t*2*pi/n),y,w*sin(t*2*pi/n)) for y,u,w in profiles for t in range(n)]
    f=[q[::-1] for q in rings(n,len(profiles))]
    if uv:
        # A single mesh/material keeps both portraits in sync in the room and distant poses.
        v += [(x,-y,z) for x,y,z in v]
        f=[tuple(range(n)),tuple(reversed(range(n,2*n)))]
    o=mesh(name,head,m,v,f)
    if uv:
        layer=o.data.uv_layers.new(name='PortraitUV')
        for loop in o.data.loops:
            x,y,z=v[loop.vertex_index]
            if y>0: x=-x
            layer.data[loop.index].uv=(.5+x/uv_diameter,.5+z/uv_diameter)
    return o

# Beveled frame around two portraits, under 2 cm deep on a 50 cm diameter.
panel('Keyline',ink,[(-.009,.219,.219),(-.009,.244,.244),(-.006,.252,.252),(.006,.252,.252),(.009,.244,.244),(.009,.219,.219)])
panel('Face',face,[(-.0094,.220,.220)],True,.440)

# Curved sleeves and trousers use the same topology in both poses.
def tube(points,radius,n=10):
    a,b,c=map(Vector,points)
    verts=[]
    for j in range(13):
        t=j/12
        center=a*(1-t)**2+b*(2*t*(1-t))+c*t*t
        tangent=((b-a)*(1-t)+(c-b)*t).normalized()
        v=tangent.cross(Vector((1,0,0))).normalized()
        u=v.cross(tangent)
        rad=radius[0]*(1-t)+radius[1]*t
        for k in range(n):
            phi=k*2*pi/n
            verts.append(center+(u*cos(phi)+v*sin(phi))*rad)
    return verts

def limb(name,m,fn,radius,walk_curves):
    def coords(r,s):
        return tube(fn(r,s),radius)
    o=mesh(name,root,m,coords(0,0),rings(10,13))
    o.shape_key_add(name='Basis')
    for i,(label,r,s) in enumerate([('Reaching',1,0),('Seated',0,1)]):
        k=o.shape_key_add(name=label)
        for pt,co in zip(k.data,coords(r,s)): pt.co=co
        for f,reach,sit,_ in keys:
            k.value=[reach,sit][i]
            k.keyframe_insert(data_path='value',frame=f)
        for f in range(WALK_START, WALK_END + 1):
            k.value=0.
            k.keyframe_insert(data_path='value',frame=f)
    walk_keys=[]
    for qi,pts in enumerate(walk_curves):
        k=o.shape_key_add(name=f'Walk{qi}')
        for pt,co in zip(k.data,tube(pts,radius)): pt.co=co
        for f,_,_,_ in keys:
            k.value=0.
            k.keyframe_insert(data_path='value',frame=f)
        walk_keys.append(k)
    for f in range(WALK_START, WALK_END + 1):
        w = walk_weights(f)
        for qi,k in enumerate(walk_keys):
            k.value = w[qi]
            k.keyframe_insert(data_path='value',frame=f)

for side in [-1,1]:
    def hand(r,s):
        r=r if side==-1 else 0
        return (.212*side-.037*r-.037*s*side,-.132-.372*r-.214*s,.582+.407*r+.232*s)
    def elbow(r,s):
        r=r if side==-1 else 0
        return (.259*side-.04*s*side,-.002-.233*r-.12*s,.735+.163*r-.056*s)
    def leg(r,s):
        return (.084*side,-.005-.26*s,.35+.119*s)
    def foot(r,s):
        return (.093*side,-.017-.273*s,.08)
    leg_offset = 0 if side == -1 else 2
    arm_offset = 2 if side == -1 else 0
    leg_walk = [leg_walk_phase(side, (q + leg_offset) % 4) for q in range(4)]
    arm_walk = [arm_walk_phase(side, (q + arm_offset) % 4) for q in range(4)]
    hip_walk = [(0.075*side + COAT_WALK_POS[q][0], 0.003 + COAT_WALK_POS[q][1], 0.66 + (COAT_WALK_POS[q][2] - 0.61)) for q in range(4)]
    sleeve_walk = [[arm_walk[q][0], arm_walk[q][1], arm_walk[q][2]] for q in range(4)]
    forearm_walk = [[arm_walk[q][2], Vector(arm_walk[q][2]).lerp(Vector(arm_walk[q][3]),.5)+Vector((.018*side,0,-.04)), arm_walk[q][3]] for q in range(4)]
    thigh_walk = [[hip_walk[q], leg_walk[q][0], leg_walk[q][1]] for q in range(4)]
    shin_walk = [[leg_walk[q][1], leg_walk[q][2], leg_walk[q][3]] for q in range(4)]
    limb('Sleeve',pine,lambda r,s: [(.101*side,-.019,.951-.18*s),(.224*side,-.012-.112*r*(side==-1),.929-.201*s),elbow(r,s)],(.066,.045),sleeve_walk)
    limb('Forearm',dark,lambda r,s: [elbow(r,s),Vector(elbow(r,s)).lerp(Vector(hand(r,s)),.5)+Vector((.018*side,0,-.045)),hand(r,s)],(.046,.034),forearm_walk)
    limb('Thigh',denim,lambda r,s: [(.075*side,.003,.66-.157*s),(.091*side,.01-.132*s,.525),leg(r,s)],(.061,.044),thigh_walk)
    limb('Shin',denim,lambda r,s: [leg(r,s),(.08*side,.01-.285*s,.22),foot(r,s)],(.045,.032),shin_walk)
    for label,m,sz,fn,wp in [
        ('Elbow',dark,(.046,)*3,elbow,[arm_walk[q][2] for q in range(4)]),
        ('Knee',denim,(.045,)*3,leg,[leg_walk[q][1] for q in range(4)]),
        ('Mitten',ink,(.059,.056,.063),hand,[arm_walk[q][3] for q in range(4)]),
    ]:
        joint=solid(label,root,m,(0,0,0),sz)
        animate(joint,lambda r,s,d: (fn(r,s),(0,0,0)),wp)
    shoe=obj('Shoe',root)
    animate(shoe,lambda r,s,d: (foot(r,s),(0,0,side*.10)),[leg_walk[q][3] for q in range(4)],[leg_walk[q][4] for q in range(4)])
    solid('Oxford',shoe,leather,(0,-.026,-.018),(.058,.099,.055))
    solid('Sole',shoe,ink,(0,-.03,-.063),(.06,.098,.017),.016)
    solid('Buckle',shoe,gold,(0,-.068,.025),(.032,.01,.005),.004)

book=obj('OpenBook',root)
book.location=(0,-.353,.8)
book.rotation_euler.x=radians(-34)
for frame,_,s,_ in keys:
    book.scale=(max(s,.0001),)*3
    book.keyframe_insert(data_path='scale',frame=frame)
for frame in (WALK_START, WALK_END):
    book.scale=(.0001,)*3
    book.keyframe_insert(data_path='scale',frame=frame)
for side in [-1,1]:
    hinge=obj('Leaf',book)
    hinge.rotation_euler.y=-.21*side
    solid('Binding',hinge,cloth,(side*.088,0,0),(.09,.111,.006),.004)
    solid('PageBlock',hinge,paper,(side*.085,0,.017),(.083,.105,.014),.005)
    solid('Foil',hinge,gold,(side*.089,0,-.007),(.055,.003,.001),.0008)
solid('Ribbon',book,rust,(.01,-.002,.033),(.007,.122,.001),.0005)
scene.frame_set(0)
bpy.ops.wm.save_as_mainfile(filepath=str(out/'reader.blend'),compress=True)

# Export only. Leave the editable .blend with its named individual parts.
# The hinged leaves never move relative to OpenBook. Bake them at full size
# to avoid sampling noise from the hidden book's 0.0001 scale during walking.
def batch_costume():
    scene.frame_set(60)
    shader = mat('ReaderClothAndBrass','FFFFFF')
    nodes, links = shader.node_tree.nodes, shader.node_tree.links
    surface = nodes.get('Principled BSDF')
    colors = nodes.new('ShaderNodeVertexColor')
    colors.layer_name = 'Dye'
    links.new(colors.outputs['Color'], surface.inputs['Base Color'])

    # One two-texel non-color map distinguishes the brass hardware from cloth.
    # Nearest sampling at the texel centers avoids bleed on small details.
    image = bpy.data.images.new('ReaderMetal', 2, 1, alpha=False)
    image.colorspace_settings.name = 'Non-Color'
    image.pixels.foreach_set([0,0,0,1, 0,0,gold.node_tree.nodes.get('Principled BSDF').inputs['Metallic'].default_value,1])
    image.pack()
    texture = nodes.new('ShaderNodeTexImage')
    texture.interpolation = 'Closest'
    texture.image = image
    channels = nodes.new('ShaderNodeSeparateColor')
    links.new(texture.outputs['Color'], channels.inputs['Color'])
    links.new(channels.outputs['Blue'], surface.inputs['Metallic'])

    def combine(parent, parts):
        verts, faces, smooth, dyes, metal = [], [], [], [], []
        inverse = parent.matrix_world.inverted()
        for part in parts:
            assert not part.animation_data and not part.data.shape_keys
            data = part.data
            transform = inverse @ part.matrix_world
            offset = len(verts)
            verts.extend(transform @ v.co for v in data.vertices)
            faces.extend(tuple(offset + i for i in p.vertices) for p in data.polygons)
            smooth.extend(p.use_smooth for p in data.polygons)
            dyes.extend([data.materials[0].diffuse_color[:]] * len(data.vertices))
            metal.extend([data.materials[0] == gold] * len(data.vertices))
        for part in parts:
            bpy.data.objects.remove(part, do_unlink=True)
        joined = mesh(parent.name + 'Details', parent, shader, verts, faces).data
        for polygon, flag in zip(joined.polygons, smooth):
            polygon.use_smooth = flag
        dye = joined.color_attributes.new(name='Dye', type='FLOAT_COLOR', domain='POINT')
        for point, color_value in zip(dye.data, dyes):
            point.color = color_value
        uv = joined.uv_layers.new()
        for loop in joined.loops:
            uv.data[loop.index].uv = (.75 if metal[loop.vertex_index] else .25, .5)

    # Keep head/portrait UVs, animated joints, limb morphs and attachment
    # origins separate. Each shoe retains its own translation and rotation.
    combine(body, [part for part in body.children if part.type == 'MESH'])
    for shoe in [child for child in root.children if child.name.startswith('Shoe')]:
        combine(shoe, list(shoe.children))
    combine(book, [part for part in book.children_recursive if part.type == 'MESH'])
    for hinge in [child for child in book.children if child.name.startswith('Leaf')]:
        bpy.data.objects.remove(hinge, do_unlink=True)
    scene.frame_set(0)

batch_costume()
bpy.ops.export_scene.gltf(filepath=str(out/'reader.glb'),export_format='GLB',export_animation_mode='SCENE',
    export_extras=True,export_frame_range=True,export_force_sampling=True,export_morph=True,
    export_morph_normal=True,export_anim_scene_split_object=False)

# A preview set only. No part of the library is embedded in the character.
library=out.parent/'library/out/final/library.blend'
def sample_set():
    prefixes=('Stacks.rear_bay_1','Stacks.rear_bay_2','R5.')
    with bpy.data.libraries.load(str(library),link=False) as (src,dest):
        dest.objects=[n for n in src.objects if n.startswith(prefixes) and not n.startswith('R5.chair_R')]
    stand=obj('DisplayBay')
    stand.location=(-1.305,-2.515,0)
    stand.rotation_euler.z=radians(90)
    desk=obj('WritingTable')
    desk.location=(.9-.66*.5,-.66*.866,0)
    desk.rotation_euler.z=radians(-120)
    for o in dest.objects:
        scene.collection.objects.link(o)
        if o.name.startswith('Stacks.'):
            o.parent=stand
        elif o.name=='R5.chair_L':
            o.parent=desk
            o.location=(-.66,0,0)
            o.rotation_euler.z=radians(90)
        elif not o.name.endswith('.mesh'):
            o.parent=desk
    return stand,desk

# Use a single stage, with a posed copy made from evaluated geometry.
scene.frame_set(24)
root.location=(-.73,0,0)
root.rotation_euler.z=radians(-55)
bpy.context.view_layer.update()
graph=bpy.context.evaluated_depsgraph_get()
for o in list(root.children_recursive):
    if o.type!='MESH' or o.matrix_world.to_scale().length<.001: continue
    snapshot=bpy.data.meshes.new_from_object(o.evaluated_get(graph))
    frozen=obj('Browsing_'+o.name,None,snapshot)
    frozen.matrix_world=o.matrix_world.copy()
    if o.name=='Face':
        sample=face.copy()
        sample.node_tree.nodes.get(tex.name).image=sample_avatar(alternate=True)
        snapshot.materials[0]=sample
root.location=(.9,0,0)
root.rotation_euler.z=radians(-30)
scene.frame_set(60)
sample_set()
bg=mat('Studio','C8A783')
solid('Ground',None,bg,(0,0,-.04),(15,15,.04),0)
world=bpy.data.worlds.new('WarmPaper')
world.color=(.39,.32,.26)
scene.world=world
def aim(o,target):
    o.rotation_euler=(Vector(target)-o.location).to_track_quat('-Z','Y').to_euler()
def lamp(name,where,energy,size,tint):
    l=obj(name,None,bpy.data.lights.new(name,'AREA'))
    l.location=where
    l.data.energy=energy
    l.data.shape='DISK'
    l.data.size=size
    l.data.color=tint
    aim(l,(0,0,.85))
lamp('Window',(1,-3,4),280,4,(1,.91,.8))
lamp('Edge',(-1,2,3),300,2,(1,.76,.47))
cam=obj('Preview',None,bpy.data.cameras.new('Preview'))
cam.location=(1.48,-6,2.48)
aim(cam,(-.055,-.12,.87))
cam.data.type='ORTHO'
cam.data.ortho_scale=3.84
scene.camera=cam
scene.render.engine='CYCLES'
scene.cycles.samples=12
scene.cycles.use_denoising=True
scene.render.resolution_x,scene.render.resolution_y=1280,864
scene.render.resolution_percentage=100
scene.render.filepath=str(out/'preview.png')
bpy.ops.render.render(write_still=True)
