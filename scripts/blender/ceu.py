# Céu do AgentOrbit gerado no Blender (Cycles): Via Láctea com bojo, nuvens de estrelas e faixas
# de poeira, nebulosas de emissão e três camadas de estrelas. Só o "mundo" é renderizado, numa
# panorâmica equiretangular. Decoração com seed fixa: não representa dado nenhum.
#
# Uso (Blender 5.3, sem janela):
#   blender -b --factory-startup --python scripts/blender/ceu.py -- <saída.webp> [largura] [amostras]
#
# Convenção, medida na própria imagem (o bojo cai na direção C e o polo N fica escuro): para uma
# direção d do three.js (y para cima), u = 0,5 + atan(d.x, -d.z) / 2π e v = 0,5 + asin(d.y) / π
# (v = 0 embaixo). shaders/sky.pano.frag.glsl lê assim. Ao mudar C ou N, confira de novo.
import math
import sys

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT = argv[0] if argv else '//ceu.webp'
WIDTH = int(argv[1]) if len(argv) > 1 else 4096
SAMPLES = int(argv[2]) if len(argv) > 2 else 64

# Plano galáctico passando pelo centro da visão geral (câmera a 40° olhando para -z), cruzando a
# tela inclinado ~25°; o bojo fica ~20° à direita e acima do buraco negro.
N = Vector((-0.423, 0.694, -0.583)).normalized()  # polo galáctico
C = Vector((0.310, -0.493, -0.813)).normalized()  # centro galáctico
C = (C - N * C.dot(N)).normalized()
E = N.cross(C).normalized()

sc = bpy.context.scene
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)

# Cycles na GPU, se houver (OptiX, depois CUDA); senão CPU.
sc.render.engine = 'CYCLES'
try:
    prefs = bpy.context.preferences.addons['cycles'].preferences
    for kind in ('OPTIX', 'CUDA', 'HIP', 'ONEAPI', 'METAL'):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
            gpus = [d for d in prefs.devices if d.type == kind]
            if gpus:
                for d in prefs.devices:
                    d.use = d.type == kind
                sc.cycles.device = 'GPU'
                print('DISPOSITIVO', kind, [d.name for d in gpus])
                break
        except Exception:
            continue
except Exception as e:
    print('sem GPU:', e)

sc.cycles.samples = SAMPLES
sc.cycles.use_adaptive_sampling = False
sc.cycles.use_denoising = False
sc.cycles.seed = 7
sc.cycles.filter_width = 1.5
sc.render.resolution_x = WIDTH
sc.render.resolution_y = WIDTH // 2
sc.render.resolution_percentage = 100
sc.render.dither_intensity = 1.0
sc.view_settings.view_transform = 'Standard'
sc.view_settings.look = 'None'
sc.view_settings.exposure = 0.0
sc.view_settings.gamma = 1.0
sc.display_settings.display_device = 'sRGB'

cam_data = bpy.data.cameras.new('pano')
cam_data.type = 'PANO'
cam_data.panorama_type = 'EQUIRECTANGULAR'
cam = bpy.data.objects.new('pano', cam_data)
sc.collection.objects.link(cam)
sc.camera = cam

world = bpy.data.worlds.new('ceu')
sc.world = world
try:
    world.use_nodes = True
except Exception:
    pass
nt = world.node_tree
nt.nodes.clear()


# ---- ajudantes para montar o grafo de nós como expressões
def node(kind, **props):
    n = nt.nodes.new(kind)
    for k, v in props.items():
        setattr(n, k, v)
    return n


def link(src, dst_node, idx):
    if isinstance(src, (int, float)):
        dst_node.inputs[idx].default_value = src
    elif isinstance(src, tuple) and len(src) == 3 and all(isinstance(x, (int, float)) for x in src):
        dst_node.inputs[idx].default_value = src
    else:
        nt.links.new(src, dst_node.inputs[idx])


def math_op(op, a, b=0.0, clamp=False):
    n = node('ShaderNodeMath', operation=op, use_clamp=clamp)
    link(a, n, 0)
    link(b, n, 1)
    return n.outputs[0]


def add(a, b):
    return math_op('ADD', a, b)


def mul(a, b):
    return math_op('MULTIPLY', a, b)


def gauss(x, w):
    """exp(-(x/w)²)"""
    q = mul(x, 1.0 / w)
    return math_op('EXPONENT', mul(mul(q, q), -1.0))


def smooth(x, lo, hi):
    n = node('ShaderNodeMapRange', interpolation_type='SMOOTHSTEP', clamp=True)
    link(x, n, 'Value')
    n.inputs['From Min'].default_value = lo
    n.inputs['From Max'].default_value = hi
    n.inputs['To Min'].default_value = 0.0
    n.inputs['To Max'].default_value = 1.0
    return n.outputs['Result']


def vmath(op, a, b=None, scale=None):
    n = node('ShaderNodeVectorMath', operation=op)
    link(a, n, 0)
    if b is not None:
        link(b, n, 1)
    if scale is not None:
        n.inputs['Scale'].default_value = scale
    return n.outputs['Value'] if op in ('DOT_PRODUCT', 'LENGTH', 'DISTANCE') else n.outputs['Vector']


def dot(v, axis):
    return vmath('DOT_PRODUCT', v, tuple(axis))


def noise(v, scale, detail, rough, distortion=0.0, offset=(0.0, 0.0, 0.0)):
    n = node('ShaderNodeTexNoise', noise_dimensions='3D')
    if hasattr(n, 'noise_type'):
        n.noise_type = 'FBM'
    link(vmath('ADD', v, offset), n, 'Vector')
    n.inputs['Scale'].default_value = scale
    n.inputs['Detail'].default_value = detail
    n.inputs['Roughness'].default_value = rough
    n.inputs['Distortion'].default_value = distortion
    return n.outputs['Fac']


def stars(v, scale, sigma, power, gain, seed, keep):
    """Estrelas numa fração `keep` das células de Voronoi: perfil gaussiano (sigma em unidades da
    célula), brilho aleatório por célula elevado a `power` (muitas fracas, poucas fortes) e cor
    própria. Com todas as células acesas o céu vira um cinza (milhões de estrelas)."""
    n = node('ShaderNodeTexVoronoi', voronoi_dimensions='3D', feature='F1', distance='EUCLIDEAN')
    link(vmath('ADD', v, (seed, seed * 1.7, seed * 2.3)), n, 'Vector')
    n.inputs['Scale'].default_value = scale
    n.inputs['Randomness'].default_value = 1.0
    prof = gauss(n.outputs['Distance'], sigma)
    sep = node('ShaderNodeSeparateColor')
    link(n.outputs['Color'], sep, 0)
    on = math_op('GREATER_THAN', sep.outputs[2], 1.0 - keep)
    bright = mul(mul(math_op('POWER', sep.outputs[0], power), gain), on)
    lum = mul(prof, bright)
    # temperatura: maioria branco-azulada, algumas amarelas e laranja
    ramp = node('ShaderNodeValToRGB')
    el = ramp.color_ramp.elements
    el[0].position = 0.0
    el[0].color = (1.0, 0.55, 0.32, 1.0)
    el[1].position = 1.0
    el[1].color = (0.7, 0.82, 1.0, 1.0)
    mid = el.new(0.35)
    mid.color = (1.0, 0.86, 0.65, 1.0)
    mid2 = el.new(0.6)
    mid2.color = (1.0, 0.97, 0.93, 1.0)
    link(sep.outputs[1], ramp, 'Fac')
    return lum, ramp.outputs['Color']


def col_scale(color, value):
    n = node('ShaderNodeVectorMath', operation='SCALE')
    link(color, n, 0)
    link(value, n, 'Scale')
    return n.outputs['Vector']


def col_add(a, b):
    return vmath('ADD', a, b)


def col_mul(a, b):
    return vmath('MULTIPLY', a, b)


def mix_col(a, b, t):
    n = node('ShaderNodeMix', data_type='RGBA', blend_type='MIX', clamp_factor=True)
    link(t, n, 'Factor')
    nt.links.new(a, n.inputs[6]) if not isinstance(a, tuple) else setattr(n.inputs[6], 'default_value', (*a, 1.0))
    nt.links.new(b, n.inputs[7]) if not isinstance(b, tuple) else setattr(n.inputs[7], 'default_value', (*b, 1.0))
    return n.outputs[2]


def rgb(r, g, b):
    n = node('ShaderNodeRGB')
    n.outputs[0].default_value = (r, g, b, 1.0)
    return n.outputs[0]


# ---- direção e referencial galáctico
tc = node('ShaderNodeTexCoord')
D = vmath('NORMALIZE', tc.outputs['Generated'])
xc = dot(D, C)
ye = dot(D, E)
b = dot(D, N)
comb = node('ShaderNodeCombineXYZ')
link(xc, comb, 0)
link(ye, comb, 1)
link(b, comb, 2)
Gg = comb.outputs[0]  # (rumo ao centro, lateral, latitude)

# ---- Via Láctea
disk = gauss(b, 0.15)
thick = gauss(b, 0.36)
# bojo: elipse em torno do centro (mais larga na longitude)
dc = add(1.0, mul(xc, -1.0))  # 1 - cos(ângulo ao centro)
bulge = mul(math_op('EXPONENT', mul(dc, -1.0 / 0.035)), gauss(b, 0.16))
lon = add(0.4, mul(math_op('POWER', add(0.5, mul(xc, 0.5)), 2.0), 0.6))
# variação lenta ao longo da faixa (trechos mais largos e brilhantes)
lon = mul(lon, add(0.45, mul(smooth(noise(Gg, 1.6, 2.0, 0.5, 0.0, (3.0, 8.0, 1.0)), 0.3, 0.7), 1.1)))
# nuvens de estrelas: ruído esticado ao longo do plano
clouds = smooth(noise(vmath('MULTIPLY', Gg, (4.0, 4.0, 11.0)), 1.0, 7.0, 0.58, 0.2), 0.36, 0.74)
# faixas de poeira: filamentos escuros concentrados no plano, mais uma fenda central
lanes_n = noise(vmath('MULTIPLY', Gg, (3.0, 3.0, 13.0)), 1.0, 9.0, 0.62, 0.35, (5.0, 1.0, 3.0))
lanes = mul(smooth(lanes_n, 0.47, 0.6), gauss(add(b, -0.004), 0.075))
rift = mul(gauss(add(b, 0.012), 0.022), smooth(noise(vmath('MULTIPLY', Gg, (2.0, 2.0, 6.0)), 1.0, 6.0, 0.6, 0.3, (9.0, 2.0, 1.0)), 0.32, 0.55))
absorb = math_op('MAXIMUM', lanes, mul(rift, 0.9))
trans = add(1.0, mul(absorb, -0.88))

disk_col = rgb(0.72, 0.8, 1.0)
core_col = rgb(1.0, 0.76, 0.48)
glow_amt = add(add(mul(mul(mul(disk, add(0.22, mul(clouds, 0.78))), lon), 0.32), mul(thick, 0.035)), mul(bulge, 0.85))
glow_col = mix_col(disk_col, core_col, add(mul(bulge, 1.6), mul(math_op('POWER', add(0.5, mul(xc, 0.5)), 6.0), 0.5)))
glow = col_scale(glow_col, mul(glow_amt, trans))
# borda avermelhada da poeira (luz avermelhada atravessando a borda das faixas)
dust_edge = mul(mul(smooth(lanes_n, 0.42, 0.5), add(1.0, mul(smooth(lanes_n, 0.5, 0.58), -1.0))), mul(disk, 0.05))
glow = col_add(glow, col_scale(rgb(0.9, 0.45, 0.25), dust_edge))

# ---- nebulosas de emissão (H-alfa rosada e OIII azul-esverdeada), perto do plano
neb_mask = smooth(noise(D, 2.4, 2.0, 0.5, 0.0, (17.0, 3.0, 8.0)), 0.56, 0.72)
neb_detail = smooth(noise(D, 9.0, 10.0, 0.66, 0.7, (2.0, 11.0, 5.0)), 0.38, 0.82)
neb_amt = mul(mul(mul(neb_mask, neb_detail), gauss(b, 0.32)), 0.55)
neb_pick = smooth(noise(D, 1.4, 1.0, 0.5, 0.0, (31.0, 7.0, 13.0)), 0.45, 0.55)
neb_col = mix_col(rgb(1.0, 0.22, 0.32), rgb(0.22, 0.8, 0.78), neb_pick)
neb = col_scale(neb_col, mul(neb_amt, trans))

# ---- estrelas: fundo uniforme, brilhantes raras e o grão denso da Via Láctea
# sigma ≈ 0,0011 rad (~0,7 px a 4096) nas três; ~70 mil, ~6 mil e ~130 mil (só na faixa)
sA, cA = stars(D, 300.0, 0.32, 3.0, 0.5, 1.3, 0.05)
sB, cB = stars(D, 120.0, 0.13, 2.5, 1.6, 7.7, 0.03)
sC, cC = stars(D, 700.0, 0.75, 4.0, 0.22, 4.1, 0.12)
star_w = add(0.45, mul(thick, 0.55))
st = col_add(col_scale(cA, mul(mul(sA, star_w), trans)), col_scale(cB, sB))
st = col_add(st, col_scale(cC, mul(mul(mul(sC, disk), add(0.3, mul(clouds, 0.7))), trans)))

base = rgb(0.0022, 0.0028, 0.0055)
sky = col_add(col_add(col_add(base, glow), neb), st)

bg = node('ShaderNodeBackground')
link(sky, bg, 'Color')
bg.inputs['Strength'].default_value = 1.0
wo = node('ShaderNodeOutputWorld')
nt.links.new(bg.outputs[0], wo.inputs['Surface'])

fmt = sc.render.image_settings
if OUT.lower().endswith('.webp'):
    fmt.file_format = 'WEBP'
    fmt.quality = 90
    fmt.color_mode = 'RGB'
else:
    fmt.file_format = 'PNG'
    fmt.color_mode = 'RGB'
    fmt.color_depth = '8'
sc.render.filepath = OUT
bpy.ops.render.render(write_still=True)
print('SALVO', OUT, sc.render.resolution_x, 'x', sc.render.resolution_y)
