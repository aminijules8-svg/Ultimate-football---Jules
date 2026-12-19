from ursina import *
from ursina import color
import math

app = Ursina(
    title='Striker 3D',
    borderless=False,
    fullscreen=False,
    development_mode=False,
)

# Window & Lighting
window.color = color.rgb(120, 185, 240)
DirectionalLight(y=12, z=8, shadows=True).look_at(Vec3(0, 0, 0))
AmbientLight(color=color.rgba(190, 205, 220, 0.7))

# Pitch & Markings
pitch = Entity(model='plane', scale=(56, 1, 84), color=color.rgb(42, 130, 56), collider='box')
Entity(model='cube', scale=(0.25, 0.02, 80), position=(-26, 0.02, 0), color=color.white)
Entity(model='cube', scale=(0.25, 0.02, 80), position=(26, 0.02, 0), color=color.white)
Entity(model='cube', scale=(52, 0.02, 0.25), position=(0, 0.02, -40), color=color.white)
Entity(model='cube', scale=(52, 0.02, 0.25), position=(0, 0.02, 40), color=color.white)
Entity(model='cube', scale=(52, 0.02, 0.25), position=(0, 0.02, 0), color=color.white)

# Goal (North end)
goal_z = 38
goal_width = 10
goal_height = 3.2
goal_depth = 2.4
Entity(model='cube', scale=(0.25, goal_height, 0.25), position=(-goal_width/2, goal_height/2, goal_z), color=color.white)
Entity(model='cube', scale=(0.25, goal_height, 0.25), position=(goal_width/2, goal_height/2, goal_z), color=color.white)
Entity(model='cube', scale=(goal_width + 0.25, 0.25, 0.25), position=(0, goal_height, goal_z), color=color.white)
Entity(model='cube', scale=(goal_width, goal_height, 0.1), position=(0, goal_height/2, goal_z + goal_depth), color=color.rgba(255, 255, 255, 0.35))

# Procedural Player Model (matches turnaround reference)
def build_player_model():
    root = Entity(position=(0, 0, 0))

    skin = color.rgb(198, 146, 118)
    jersey_blue = color.rgb(0, 108, 210)
    navy = color.rgb(14, 24, 58)
    hair_grey = color.rgb(108, 110, 114)
    cleat_orange = color.rgb(245, 118, 62)

    # Torso (Jersey)
    Entity(parent=root, model='cube', scale=(0.56, 0.68, 0.30), position=(0, 1.18, 0), color=jersey_blue)
    # White collar
    Entity(parent=root, model='cylinder', scale=(0.26, 0.06, 0.24), position=(0, 1.53, 0), color=color.white)
    # White jersey side stripes
    for side in (-1, 1):
        Entity(parent=root, model='cube', scale=(0.06, 0.66, 0.31), position=(side * 0.22, 1.17, 0), color=color.white)

    # Head, Hair & Beard
    Entity(parent=root, model='sphere', scale=(0.30, 0.34, 0.30), position=(0, 1.72, 0), color=skin)
    Entity(parent=root, model='sphere', scale=(0.31, 0.18, 0.31), position=(0, 1.83, -0.02), color=hair_grey)
    Entity(parent=root, model='cube', scale=(0.24, 0.14, 0.16), position=(0, 1.60, 0.10), color=hair_grey)
    # Eyes
    for side in (-1, 1):
        Entity(parent=root, model='sphere', scale=0.035, position=(side * 0.06, 1.74, 0.13), color=color.black)

    # Shorts (Navy with white side stripes)
    Entity(parent=root, model='cube', scale=(0.52, 0.28, 0.30), position=(0, 0.72, 0), color=navy)
    for side in (-1, 1):
        Entity(parent=root, model='cube', scale=(0.04, 0.27, 0.31), position=(side * 0.26, 0.72, 0), color=color.white)

    # Arms (sleeves + white cuffs + skin)
    left_arm = Entity(parent=root, position=(-0.36, 1.44, 0))
    right_arm = Entity(parent=root, position=(0.36, 1.44, 0))
    for arm in (left_arm, right_arm):
        Entity(parent=arm, model='cube', scale=(0.16, 0.24, 0.18), position=(0, -0.10, 0), color=jersey_blue)
        Entity(parent=arm, model='cube', scale=(0.17, 0.04, 0.19), position=(0, -0.22, 0), color=color.white)
        Entity(parent=arm, model='cube', scale=(0.12, 0.36, 0.13), position=(0, -0.40, 0), color=skin)

    # Legs (thighs, white socks with blue bands, white/orange cleats)
    left_leg = Entity(parent=root, position=(-0.15, 0.62, 0))
    right_leg = Entity(parent=root, position=(0.15, 0.62, 0))
    for leg in (left_leg, right_leg):
        Entity(parent=leg, model='cube', scale=(0.16, 0.24, 0.18), position=(0, -0.12, 0), color=skin)
        Entity(parent=leg, model='cube', scale=(0.15, 0.34, 0.16), position=(0, -0.40, 0), color=color.white)
        Entity(parent=leg, model='cube', scale=(0.16, 0.045, 0.17), position=(0, -0.28, 0), color=jersey_blue)
        Entity(parent=leg, model='cube', scale=(0.16, 0.045, 0.17), position=(0, -0.35, 0), color=jersey_blue)
        # Cleat (white upper + orange sole)
        Entity(parent=leg, model='cube', scale=(0.16, 0.08, 0.30), position=(0, -0.57, 0.07), color=color.white)
        Entity(parent=leg, model='cube', scale=(0.17, 0.03, 0.31), position=(0, -0.605, 0.07), color=cleat_orange)

    return root, left_arm, right_arm, left_leg, right_leg

player, left_arm, right_arm, left_leg, right_leg = build_player_model()

# Ball
ball = Entity(model='sphere', scale=0.45, position=(0, 0.225, 2.2), color=color.white)
ball_vel = Vec3(0, 0, 0)

# Score & HUD
score = 0
score_text = Text(text=f'Goals: {score}', position=(-0.85, 0.45), scale=1.6, color=color.white)
controls_text = Text(
    text='WASD: Move | Shift: Sprint | Space: Shoot | R: Reset',
    position=(-0.85, -0.46),
    scale=1.0,
    color=color.white,
)

walk_phase = 0.0

def reset_positions():
    global ball_vel
    player.position = Vec3(0, 0, 0)
    player.rotation_y = 0
    ball.position = Vec3(0, 0.225, 2.2)
    ball_vel = Vec3(0, 0, 0)

def input(key):
    global ball_vel
    if key == 'r':
        reset_positions()
    if key == 'space':
        dist = distance(Vec3(player.x, 0, player.z), Vec3(ball.x, 0, ball.z))
        if dist < 2.2:
            direction = player.forward.normalized()
            ball_vel = direction * 22 + Vec3(0, 5.5, 0)

def update():
    global walk_phase, ball_vel, score
    dt = time.dt

    move = Vec3(
        held_keys['d'] - held_keys['a'],
        0,
        held_keys['w'] - held_keys['s'],
    )

    if move.length() > 0:
        move = move.normalized()
        speed = 11.0 if held_keys['shift'] else 6.8
        player.position += move * speed * dt
        player.x = clamp(player.x, -25, 25)
        player.z = clamp(player.z, -39, 39)

        target_angle = math.degrees(math.atan2(move.x, move.z))
        player.rotation_y = lerp_angle(player.rotation_y, target_angle, 10 * dt)

        walk_phase += dt * (14 if held_keys['shift'] else 9)
        swing = math.sin(walk_phase) * 32
        left_leg.rotation_x = swing
        right_leg.rotation_x = -swing
        left_arm.rotation_x = -swing * 0.8
        right_arm.rotation_x = swing * 0.8
    else:
        left_leg.rotation_x = lerp(left_leg.rotation_x, 0, 10 * dt)
        right_leg.rotation_x = lerp(right_leg.rotation_x, 0, 10 * dt)
        left_arm.rotation_x = lerp(left_arm.rotation_x, 0, 10 * dt)
        right_arm.rotation_x = lerp(right_arm.rotation_x, 0, 10 * dt)

    # Dribble push
    to_ball = Vec3(ball.x - player.x, 0, ball.z - player.z)
    if to_ball.length() < 0.85 and to_ball.length() > 0.001:
        push_dir = to_ball.normalized()
        ball_vel = Vec3(push_dir.x * 8.5, max(ball_vel.y, 0.0), push_dir.z * 8.5)

    # Ball physics
    ball_vel.y -= 15.0 * dt
    ball.position += ball_vel * dt

    if ball.y < 0.225:
        ball.y = 0.225
        ball_vel.y = -ball_vel.y * 0.45 if abs(ball_vel.y) > 1.2 else 0
        ball_vel.x *= max(0, 1 - 2.6 * dt)
        ball_vel.z *= max(0, 1 - 2.6 * dt)

    # Keep ball inside pitch bounds
    if abs(ball.x) > 25.5:
        ball.x = clamp(ball.x, -25.5, 25.5)
        ball_vel.x *= -0.7
    if ball.z < -39.5:
        ball.z = -39.5
        ball_vel.z *= -0.7

    # Goal check
    if (
        abs(ball.x) < goal_width / 2
        and ball.y < goal_height
        and ball.z > goal_z
    ):
        score += 1
        score_text.text = f'Goals: {score}'
        reset_positions()

    # Smooth third-person follow camera
    desired_cam = player.position + Vec3(0, 5.5, -10.5)
    camera.position = lerp(camera.position, desired_cam, 6 * dt)
    camera.look_at(player.position + Vec3(0, 1.4, 2.5))

app.run()