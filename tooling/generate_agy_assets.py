#!/usr/bin/env python3
"""Deterministic zero-dependency asset generator for AGY Go (AGPL-3.0-or-later).

Replaces all restricted upstream brand marks, launcher icons, activity pulses,
and mascot sprites with original AGY Go orbital-levitation artwork using only
Python 3's standard library (`zlib`, `struct`, `math`, `json`).
"""

import json
import math
import pathlib
import struct
import zlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
APP = ROOT / "app"

TILE_PATH = (
    "M34.58 18C31.39 18.13 29.27 18.57 27.14 19.54"
    "C23.87 21.03 21.03 23.87 19.54 27.14"
    "C18.57 29.27 18.13 31.39 18 34.58"
    "C18 34.58 18 73.42 18 73.42"
    "C18.13 76.61 18.57 78.73 19.54 80.86"
    "C21.03 84.13 23.87 86.97 27.14 88.46"
    "C29.27 89.43 31.39 89.87 34.58 90"
    "C34.58 90 73.42 90 73.42 90"
    "C76.61 89.87 78.73 89.43 80.86 88.46"
    "C84.13 86.97 86.97 84.13 88.46 80.86"
    "C89.43 78.73 89.87 76.61 90 73.42"
    "C90 73.42 90 34.58 90 34.58"
    "C89.87 31.39 89.43 29.27 88.46 27.14"
    "C86.97 23.87 84.13 21.03 80.86 19.54"
    "C78.73 18.57 76.61 18.13 73.42 18"
    "C73.42 18 34.58 18 34.58 18Z"
)

# Original AGY Go levitating prism + orbital ring + core spark + satellite sphere (pure M/C/Z cubic beziers).
PRISM_BODY = (
    "M54 25C56.2 25 57.6 26.5 59.1 29.6"
    "C64.8 41.2 71.2 54.8 75.5 67.2"
    "C76.9 71.2 74.1 74.2 70.4 73.1"
    "C64.2 71.2 59.0 64.0 54.0 64.0"
    "C49.0 64.0 43.8 71.2 37.6 73.1"
    "C33.9 74.2 31.1 71.2 32.5 67.2"
    "C36.8 54.8 43.2 41.2 48.9 29.6"
    "C50.4 26.5 51.8 25 54 25Z"
)
ORBIT_FIN = (
    "M27.5 61.5C24.8 56.0 29.5 47.2 38.8 42.5"
    "C43.2 40.3 46.8 43.0 43.2 46.2"
    "C36.6 52.0 34.0 58.6 38.5 63.0"
    "C41.2 65.6 31.2 69.0 27.5 61.5Z"
)
CORE_BELLY = (
    "M54 39.5C57.5 39.5 62.5 47.0 62.5 52.8"
    "C62.5 58.5 58.4 61.2 54.0 61.2"
    "C49.6 61.2 45.5 58.5 45.5 52.8"
    "C45.5 47.0 50.5 39.5 54 39.5Z"
)
SATELLITE_BUBBLE = (
    "M74.5 34.0C78.9 34.0 82.5 37.6 82.5 42.0"
    "C82.5 46.4 78.9 50.0 74.5 50.0"
    "C70.1 50.0 66.5 46.4 66.5 42.0"
    "C66.5 37.6 70.1 34.0 74.5 34.0Z"
)


def encode_png_rgba(width: int, height: int, rgba_bytes: bytes) -> bytes:
    """Encode a tightly packed RGBA buffer as an 8-bit truecolor+alpha PNG."""
    stride = width * 4
    rows = bytearray()
    for y in range(height):
        rows.append(0)  # filter type 0 (None)
        rows.extend(rgba_bytes[y * stride : (y + 1) * stride])
    compressed = zlib.compress(bytes(rows), level=6)

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"".join(
        [
            b"\x89PNG\r\n\x1a\n",
            chunk(b"IHDR", ihdr),
            chunk(b"IDAT", compressed),
            chunk(b"IEND", b""),
        ]
    )


def write_png(path: pathlib.Path, width: int, height: int, buf: bytearray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(encode_png_rgba(width, height, bytes(buf)))


def blend_pixel(buf: bytearray, w: int, h: int, x: int, y: int, r: int, g: int, b: int, a: int) -> None:
    if x < 0 or y < 0 or x >= w or y >= h or a <= 0:
        return
    idx = (y * w + x) * 4
    if a >= 255:
        buf[idx : idx + 4] = bytes((r, g, b, 255))
        return
    sa = a / 255.0
    da = buf[idx + 3] / 255.0
    out_a = sa + da * (1.0 - sa)
    if out_a <= 0:
        return
    buf[idx] = min(255, int((r * sa + buf[idx] * da * (1.0 - sa)) / out_a + 0.5))
    buf[idx + 1] = min(255, int((g * sa + buf[idx + 1] * da * (1.0 - sa)) / out_a + 0.5))
    buf[idx + 2] = min(255, int((b * sa + buf[idx + 2] * da * (1.0 - sa)) / out_a + 0.5))
    buf[idx + 3] = min(255, int(out_a * 255.0 + 0.5))


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * max(0.0, min(1.0, t))


def lerp_rgb(c0, c1, t: float):
    return (int(lerp(c0[0], c1[0], t)), int(lerp(c0[1], c1[1], t)), int(lerp(c0[2], c1[2], t)))


def render_brand_tile_rgba(
    size: int,
    bg0,
    bg1,
    fg0,
    fg1,
    accent,
    *,
    rounded: bool = False,
    circle: bool = False,
    foreground_only: bool = False,
    transparent_fg: bool = False,
    fg_scale: float = 1.0,
) -> bytearray:
    """Render crisp anti-aliased orbital prism artwork into an RGBA buffer."""
    buf = bytearray(size * size * 4)
    inv = 108.0 / size
    sat_x, sat_y, sat_r = 74.5, 41.0, 7.6

    # Precompute rounded-rect / circle mask + orbital prism SDF in 108-unit space
    half_corner = 20.0
    box_limit = 34.0  # square from 18..90 => half-width 36 around 54
    for py in range(size):
        vy = (py + 0.5) * inv
        dy_c = vy - 54.0
        for px in range(size):
            vx = (px + 0.5) * inv
            dx_c = vx - 54.0

            # Background coverage
            if not foreground_only:
                if circle:
                    d_bg = math.hypot(dx_c, dy_c) - 46.0
                elif rounded:
                    qx = max(abs(dx_c) - (42.0 - 16.0), 0.0)
                    qy = max(abs(dy_c) - (42.0 - 16.0), 0.0)
                    d_bg = math.hypot(qx, qy) - 16.0
                else:
                    d_bg = -10.0  # full-bleed mipmap background
                bg_cov = max(0.0, min(1.0, 0.5 - d_bg * 0.7))
                if bg_cov > 0:
                    grad_t = (vx + vy) / 216.0
                    br, bg_g, bb = lerp_rgb(bg0, bg1, grad_t)
                    blend_pixel(buf, size, size, px, py, br, bg_g, bb, int(bg_cov * 255))

            if transparent_fg:
                continue

            # Map into scaled foreground coordinates around center (54, 54)
            fx = 54.0 + dx_c / fg_scale
            fy = 54.0 + dy_c / fg_scale

            # Triangular prism (apex (54, 24), base left (33, 73), base right (75, 73)) with soft arch carveout
            in_prism_d = 99.0
            # Edge distances (inside positive)
            if 22.0 <= fy <= 76.0 and 26.0 <= fx <= 82.0:
                # Line left: (54,24)->(33,73), right: (54,24)->(75,73), bottom arch
                dl = ((fx - 54.0) * 49.0 - (fy - 24.0) * (-21.0)) / math.hypot(49.0, 21.0)
                dr = ((fx - 54.0) * (-49.0) - (fy - 24.0) * (21.0)) / math.hypot(49.0, 21.0)
                db = (71.5 - fy) - 6.5 * math.exp(-((fx - 54.0) / 10.5) ** 2)
                in_prism_d = -min(dl, dr, db)  # <=0 inside

            # Tilted elliptical orbit ring behind/around prism
            u = (fx - 54.0) * 0.866 + (fy - 55.0) * 0.5
            v = -(fx - 54.0) * 0.5 + (fy - 55.0) * 0.866
            d_ellipse = abs(math.hypot(u / 28.0, v / 10.5) - 1.0) * 14.0 - 2.3

            # Orbiting satellite sphere
            d_sat = math.hypot(fx - sat_x, fy - sat_y) - sat_r

            d_glyph = min(in_prism_d, d_ellipse, d_sat)
            cov = max(0.0, min(1.0, 0.5 - d_glyph * 0.85))
            if cov > 0:
                gt = max(0.0, min(1.0, (fy - 24.0) / 50.0))
                if d_sat <= in_prism_d and d_sat <= d_ellipse:
                    r, g, b = accent
                else:
                    r, g, b = lerp_rgb(fg0, fg1, gt)
                blend_pixel(buf, size, size, px, py, r, g, b, int(cov * 255))
    return buf


def generate_brand_svgs():
    brand = APP / "assets" / "brand"
    brand.mkdir(parents=True, exist_ok=True)

    glyph_light = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="22 21 64 56">
<!-- AGY Go orbital-levitation prism mark (light surface). Generated by tooling/generate_agy_assets.py; compiled by app/tool/make_brand_mark.py. -->
<defs><linearGradient id="tail" gradientUnits="userSpaceOnUse" x1="34" y1="26" x2="74" y2="74"><stop offset="0" stop-color="#3168EB"/><stop offset="1" stop-color="#1FB6FF"/></linearGradient><linearGradient id="fin" gradientUnits="userSpaceOnUse" x1="25" y1="62" x2="45" y2="42"><stop offset="0" stop-color="#4D6BFE"/><stop offset="1" stop-color="#38BDF8"/></linearGradient><radialGradient id="belly" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="matrix(14 0 0 18 54 53)"><stop offset="0" stop-color="#93C5FD"/><stop offset="0.6" stop-color="#60A5FA"/><stop offset="1" stop-color="#3B82F6"/></radialGradient><radialGradient id="bubble" gradientUnits="userSpaceOnUse" cx="74.5" cy="42" r="8.5"><stop offset="0" stop-color="#67E8F9"/><stop offset="0.55" stop-color="#38BDF8"/><stop offset="1" stop-color="#6366F1"/></radialGradient></defs>
<path id="body" fill="url(#tail)" d="{PRISM_BODY}"/><path id="fin-layer" fill="url(#fin)" d="{ORBIT_FIN}"/><path id="belly-layer" fill="url(#belly)" d="{CORE_BELLY}"/><path id="bubble-layer" fill="url(#bubble)" d="{SATELLITE_BUBBLE}"/>
</svg>
"""

    glyph_dark = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="22 21 64 56">
<!-- AGY Go orbital-levitation prism mark (dark surface). Generated by tooling/generate_agy_assets.py; compiled by app/tool/make_brand_mark.py. -->
<defs><linearGradient id="tail" gradientUnits="userSpaceOnUse" x1="34" y1="26" x2="74" y2="74"><stop offset="0" stop-color="#7AA8FF"/><stop offset="1" stop-color="#38BDF8"/></linearGradient><linearGradient id="fin" gradientUnits="userSpaceOnUse" x1="25" y1="62" x2="45" y2="42"><stop offset="0" stop-color="#818CF8"/><stop offset="1" stop-color="#67E8F9"/></linearGradient><radialGradient id="belly" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="matrix(14 0 0 18 54 53)"><stop offset="0" stop-color="#E0F2FE"/><stop offset="0.6" stop-color="#93C5FD"/><stop offset="1" stop-color="#60A5FA"/></radialGradient><radialGradient id="bubble" gradientUnits="userSpaceOnUse" cx="74.5" cy="42" r="8.5"><stop offset="0" stop-color="#CCFBF1"/><stop offset="0.55" stop-color="#67E8F9"/><stop offset="1" stop-color="#818CF8"/></radialGradient></defs>
<path id="body" fill="url(#tail)" d="{PRISM_BODY}"/><path id="fin-layer" fill="url(#fin)" d="{ORBIT_FIN}"/><path id="belly-layer" fill="url(#belly)" d="{CORE_BELLY}"/><path id="bubble-layer" fill="url(#bubble)" d="{SATELLITE_BUBBLE}"/>
</svg>
"""

    tile_svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72">
<!-- AGY Go app tile badge (108 adaptive grid). Generated by tooling/generate_agy_assets.py. -->
<defs><linearGradient id="tile-bg" gradientUnits="userSpaceOnUse" x1="18" y1="18" x2="90" y2="90"><stop offset="0" stop-color="#172554"/><stop offset="1" stop-color="#2563EB"/></linearGradient><linearGradient id="tail" gradientUnits="userSpaceOnUse" x1="34" y1="26" x2="74" y2="74"><stop offset="0" stop-color="#E0F2FE"/><stop offset="1" stop-color="#93C5FD"/></linearGradient><linearGradient id="fin" gradientUnits="userSpaceOnUse" x1="25" y1="62" x2="45" y2="42"><stop offset="0" stop-color="#93C5FD"/><stop offset="1" stop-color="#BAE6FD"/></linearGradient><radialGradient id="belly" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="matrix(14 0 0 18 54 53)"><stop offset="0" stop-color="#FFFFFF"/><stop offset="0.6" stop-color="#E0F2FE"/><stop offset="1" stop-color="#BAE6FD"/></radialGradient><radialGradient id="bubble" gradientUnits="userSpaceOnUse" cx="74.5" cy="42" r="8.5"><stop offset="0" stop-color="#FFFFFF"/><stop offset="0.55" stop-color="#A5F3FC"/><stop offset="1" stop-color="#C7D2FE"/></radialGradient></defs>
<path id="tile" fill="url(#tile-bg)" d="{TILE_PATH}"/>
<path id="body" fill="url(#tail)" d="{PRISM_BODY}"/><path id="fin-layer" fill="url(#fin)" d="{ORBIT_FIN}"/><path id="belly-layer" fill="url(#belly)" d="{CORE_BELLY}"/><path id="bubble-layer" fill="url(#bubble)" d="{SATELLITE_BUBBLE}"/>
</svg>
"""
    (brand / "glyph-light.svg").write_text(glyph_light, encoding="utf-8")
    (brand / "glyph-dark.svg").write_text(glyph_dark, encoding="utf-8")
    (brand / "tile.svg").write_text(tile_svg, encoding="utf-8")

    # Monochrome Android 13+ themed icon vector matching orbital prism silhouette
    mono_xml = f"""<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="{PRISM_BODY}" />
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="{ORBIT_FIN}" />
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="{SATELLITE_BUBBLE}" />
</vector>
"""
    mono_path = APP / "android" / "app" / "src" / "main" / "res" / "drawable" / "ic_launcher_monochrome.xml"
    mono_path.write_text(mono_xml, encoding="utf-8")


def generate_launcher_icons():
    variants = {
        "": ((23, 37, 84), (37, 99, 235), (240, 249, 255), (147, 197, 253), (103, 232, 249)),
        "_night": ((11, 16, 34), (30, 27, 75), (224, 242, 254), (129, 140, 248), (103, 232, 249)),
        "_frost": ((226, 238, 255), (191, 219, 254), (30, 58, 138), (37, 99, 235), (14, 165, 233)),
        "_ink": ((18, 21, 28), (55, 65, 81), (248, 250, 252), (203, 213, 225), (56, 189, 248)),
    }
    densities = {
        "mdpi": (48, 108),
        "hdpi": (72, 162),
        "xhdpi": (96, 216),
        "xxhdpi": (144, 324),
        "xxxhdpi": (192, 432),
    }

    res_dir = APP / "android" / "app" / "src" / "main" / "res"
    for density, (icon_px, fg_px) in densities.items():
        mdir = res_dir / f"mipmap-{density}"
        for suffix, palette in variants.items():
            bg0, bg1, fg0, fg1, acc = palette
            write_png(mdir / f"ic_launcher{suffix}.png", icon_px, icon_px, render_brand_tile_rgba(icon_px, bg0, bg1, fg0, fg1, acc, rounded=True))
            write_png(mdir / f"ic_launcher{suffix}_round.png", icon_px, icon_px, render_brand_tile_rgba(icon_px, bg0, bg1, fg0, fg1, acc, circle=True))
            write_png(mdir / f"ic_launcher{suffix}_foreground.png", fg_px, fg_px, render_brand_tile_rgba(fg_px, bg0, bg1, fg0, fg1, acc, foreground_only=True, fg_scale=0.68))

    # OHOS icon & companion widget assets
    mist = variants[""]
    ohos_base = APP / "ohos" / "AppScope" / "resources" / "base" / "media"
    ohos_entry = APP / "ohos" / "entry" / "src" / "main" / "resources" / "base" / "media"
    ohos_dark = APP / "ohos" / "entry" / "src" / "main" / "resources" / "dark" / "media"

    for suffix, pal in variants.items():
        name_bg = f"{suffix.lstrip('_') + '_' if suffix else ''}background.png"
        name_fg = f"{suffix.lstrip('_') + '_' if suffix else ''}foreground.png"
        write_png(ohos_base / name_bg, 1024, 1024, render_brand_tile_rgba(1024, *pal, transparent_fg=True))
        write_png(ohos_base / name_fg, 1024, 1024, render_brand_tile_rgba(1024, *pal, foreground_only=True, fg_scale=0.7))

    write_png(ohos_entry / "background.png", 1024, 1024, render_brand_tile_rgba(1024, *mist, transparent_fg=True))
    write_png(ohos_entry / "foreground.png", 1024, 1024, render_brand_tile_rgba(1024, *mist, foreground_only=True, fg_scale=0.7))
    write_png(ohos_entry / "icon.png", 192, 192, render_brand_tile_rgba(192, *mist, rounded=True))
    write_png(ohos_entry / "start_icon.png", 648, 648, render_brand_tile_rgba(648, *mist, foreground_only=True, fg_scale=0.85))
    for wname in ("companion_widget_happy.png", "companion_widget_idle.png", "companion_widget_sleeping.png"):
        write_png(ohos_entry / wname, 240, 240, render_brand_tile_rgba(240, *mist, foreground_only=True, fg_scale=0.82))
    for mdir in (ohos_entry, ohos_dark):
        write_png(mdir / "shortcut_background.png", 1024, 1024, render_brand_tile_rgba(1024, *mist, transparent_fg=True))
        for sname in ("shortcut_new_chat_foreground.png", "shortcut_voice_foreground.png"):
            write_png(mdir / sname, 1024, 1024, render_brand_tile_rgba(1024, *mist, foreground_only=True, fg_scale=0.6))


def generate_star_picture():
    out = APP / "assets" / "star" / "star_orbit.png"
    mist = ((23, 37, 84), (37, 99, 235), (240, 249, 255), (147, 197, 253), (103, 232, 249))
    write_png(out, 576, 576, render_brand_tile_rgba(576, *mist, circle=True, fg_scale=0.95))


def generate_orbit_pulse_sprites():
    """Replace app/assets/whale with original white+alpha Orbit Pulse masks (WhaleSprites schema)."""
    out_dir = APP / "assets" / "whale"
    out_dir.mkdir(parents=True, exist_ok=True)
    fw, fh, cols = 120, 96, 6

    specs = [
        (1, "whale_1.png", 1, 0),
        (2, "whale_2.png", 12, 45),
        (3, "whale_3.png", 18, 30),
        (4, "whale_4.png", 24, 22),
    ]
    levels_json = []

    for level, fname, frame_count, frame_ms in specs:
        rows = math.ceil(frame_count / cols)
        sheet_w = cols * fw
        sheet_h = rows * fh
        buf = bytearray(sheet_w * sheet_h * 4)

        for fi in range(frame_count):
            col = fi % cols
            row = fi // cols
            ox = col * fw
            oy = row * fh
            phase = (2.0 * math.pi * fi) / max(1, frame_count)
            pulse = 0.0 if level == 1 else math.sin(phase)
            bob_y = 48.0 + (0.0 if level == 1 else -4.0 * pulse * (level * 0.45))

            for py in range(fh):
                for px in range(fw):
                    dx = px - 60.0
                    dy = py - bob_y

                    # Central diamond prism + orbital wave ring + orbiting satellite
                    d_diamond = (abs(dx) / 14.0 + abs(dy) / 17.0 - 1.0) * 11.0
                    rx = dx * math.cos(0.35 + phase * 0.5) + dy * math.sin(0.35 + phase * 0.5)
                    ry = -dx * math.sin(0.35 + phase * 0.5) + dy * math.cos(0.35 + phase * 0.5)
                    ring_r = 26.0 + (2.5 * pulse if level >= 2 else 0.0)
                    d_ring = abs(math.hypot(rx, ry * 2.1) - ring_r) - 2.6

                    sat_ang = phase + 0.8
                    sx = math.cos(sat_ang) * 28.0
                    sy = math.sin(sat_ang) * 12.0
                    d_sat = math.hypot(dx - sx, dy - sy) - 5.2

                    dist = min(d_diamond, d_ring, d_sat)
                    alpha = max(0.0, min(1.0, 0.55 - dist * 0.7))
                    if alpha > 0.02:
                        blend_pixel(buf, sheet_w, sheet_h, ox + px, oy + py, 255, 255, 255, int(alpha * 255))

        write_png(out_dir / fname, sheet_w, sheet_h, buf)
        levels_json.append(
            {"level": level, "image": fname, "frames": frame_count, "frameMs": frame_ms, "source": f"orbit-{level}"}
        )

    manifest = {
        "frameWidth": fw,
        "frameHeight": fh,
        "columns": cols,
        "levels": levels_json,
    }
    (out_dir / "whale.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


def draw_orbit_bot_frame(buf: bytearray, sheet_w: int, sheet_h: int, ox: int, oy: int, scale: int, mode: str, frame: int):
    """Draw a 32x32 pixel-art Orbit Bot frame at (ox, oy) scaled by `scale`."""
    # Pixel art grid (32x32 art coords)
    # Colors
    body_dark = (30, 58, 138, 255)
    body_mid = (59, 130, 246, 255)
    body_hi = (147, 197, 253, 255)
    visor = (15, 23, 42, 255)
    eye_cyan = (103, 232, 249, 255)
    eye_gold = (253, 224, 71, 255)
    eye_green = (74, 222, 128, 255)
    eye_red = (248, 113, 113, 255)
    outline = (15, 23, 42, 255)
    thruster = (56, 189, 248, 220)

    def put(ax: int, ay: int, color):
        if ax < 0 or ay < 0 or ax >= 32 or ay >= 32:
            return
        r, g, b, a = color
        for sy in range(scale):
            for sx in range(scale):
                blend_pixel(buf, sheet_w, sheet_h, ox + ax * scale + sx, oy + ay * scale + sy, r, g, b, a)

    bob = [0, -1, 0, 1][frame % 4]
    tilt = 1 if mode == "roam" and frame % 2 == 1 else 0

    # Antenna + glowing orbital bulb
    ant_y = 4 + bob
    put(15, ant_y + 2, outline)
    put(16, ant_y + 2, outline)
    orb_color = eye_red if mode == "error" else (eye_gold if mode == "thinking" else (eye_green if mode == "done" else eye_cyan))
    put(15, ant_y, orb_color)
    put(16, ant_y, orb_color)

    # Rounded square bot head (x: 8..23, y: 7..21)
    top = 7 + bob
    bot = 21 + bob
    for y in range(top, bot + 1):
        for x in range(8 + tilt, 24 + tilt):
            if (x in (8 + tilt, 23 + tilt) and y in (top, bot)):
                continue
            is_edge = x in (8 + tilt, 23 + tilt) or y in (top, bot)
            c = outline if is_edge else (body_hi if y < top + 4 else (body_mid if y < bot - 2 else body_dark))
            put(x, y, c)

    # Visor band (x: 10..21, y: top+4..top+9)
    for y in range(top + 4, top + 10):
        for x in range(10 + tilt, 22 + tilt):
            put(x, y, visor)

    # Eyes
    eye_col = eye_red if mode == "error" else (eye_green if mode == "done" else (eye_gold if mode == "thinking" else eye_cyan))
    if mode == "sleeping":
        for dx in (12, 13, 18, 19):
            put(dx + tilt, top + 7, eye_col)
    elif mode == "thinking":
        shift = (frame % 3) - 1
        for dx in (12 + shift, 13 + shift, 18 + shift, 19 + shift):
            put(dx, top + 6, eye_col)
            put(dx, top + 7, eye_col)
    else:
        blink = mode == "idle" and frame == 3
        for dx in (12, 13, 18, 19):
            put(dx + tilt, top + 7, eye_col)
            if not blink:
                put(dx + tilt, top + 6, eye_col)

    # Side ear-pods / thrusters
    for dy in (top + 5, top + 6, top + 7):
        put(7 + tilt, dy, body_dark)
        put(24 + tilt, dy, body_dark)

    # Lower chassis / hover core (y: bot+1..bot+4)
    for x in range(11 + tilt, 21 + tilt):
        put(x, bot + 1, outline)
        put(x, bot + 2, body_mid)
    # Floating hover thruster glow (pulses across frames)
    glow_w = 2 if frame % 2 == 0 else 4
    gx0 = 16 - glow_w + tilt
    gx1 = 16 + glow_w + tilt
    for x in range(gx0, gx1):
        put(x, bot + 4, thruster)
    if mode == "working":
        # Spinning orbital Spark next to bot
        ang = frame * math.pi / 2.0
        sx = int(round(16 + math.cos(ang) * 11))
        sy = int(round(15 + bob + math.sin(ang) * 4))
        put(sx, sy, eye_gold)


def generate_orbit_bot_pet():
    out_dir = APP / "assets" / "pets" / "orbit-bot"
    out_dir.mkdir(parents=True, exist_ok=True)
    scale = 2
    art = 32
    fw = art * scale
    fh = art * scale
    cols = 4

    anims_spec = {
        "idle": ("idle.png", "idle", 4, [420, 420, 420, 180], True),
        "thinking": ("thinking.png", "thinking", 4, [240, 240, 240, 240], True),
        "working": ("working.png", "working", 4, [150, 150, 150, 150], True),
        "sleeping": ("sleeping.png", "sleeping", 4, [500, 500, 500, 500], True),
        "done": ("done.png", "done", 4, [180, 180, 220, 220], False),
        "error": ("error.png", "error", 4, [180, 180, 180, 180], False),
        "attention": ("attention.png", "attention", 4, [200, 200, 200, 200], True),
        "roam": ("roam.png", "roam", 4, [160, 160, 160, 160], True),
        "drag": ("drag.png", "drag", 4, [160, 160, 160, 160], True),
    }

    animations_json = {}
    for name, (sheet, mode, count, durations, loop) in anims_spec.items():
        buf = bytearray(cols * fw * fh * 4)
        for fi in range(count):
            draw_orbit_bot_frame(buf, cols * fw, fh, fi * fw, 0, scale, mode, fi)
        write_png(out_dir / sheet, cols * fw, fh, buf)
        animations_json[name] = {
            "sheet": sheet,
            "frameW": fw,
            "frameH": fh,
            "cols": cols,
            "box": {"x": 0, "y": 0, "w": art, "h": art},
            "loop": loop,
            "frames": [{"i": i, "ms": durations[i]} for i in range(count)],
        }

    pack = {
        "schema": 1,
        "id": "orbit-bot",
        "name": "Orbit Bot",
        "author": "AGY Go Contributors",
        "license": "AGPL-3.0-or-later",
        "source": "AGY Go Original",
        "pixelArt": True,
        "scale": scale,
        "canvas": {"w": art, "h": art},
        "anchor": {"x": 16, "y": 29},
        "contentBox": {"x": 7, "y": 4, "w": 18, "h": 24},
        "animations": animations_json,
        "states": {
            "idle": ["idle"],
            "thinking": ["thinking"],
            "working": ["working"],
            "compacting": ["thinking"],
            "sleeping": ["sleeping"],
            "done": ["done"],
            "error": ["error"],
            "attention": ["attention"],
            "waking": ["done"],
        },
        "roam": {"anim": "roam", "facing": "right"},
        "reactions": {
            "tap": "done",
            "drag": "drag",
        },
        "timings": {"sleepAfterMs": 60000},
    }
    (out_dir / "pack.json").write_text(json.dumps(pack, indent=2) + "\n", encoding="utf-8")


def generate_docs_and_site_assets():
    banner = ROOT / "docs" / "assets" / "agy-go-banner.svg"
    banner.parent.mkdir(parents=True, exist_ok=True)
    banner.write_text(
        f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 200">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0B1224"/>
      <stop offset="1" stop-color="#1E3A8A"/>
    </linearGradient>
    <linearGradient id="prism" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#7AA8FF"/>
      <stop offset="1" stop-color="#38BDF8"/>
    </linearGradient>
  </defs>
  <rect width="800" height="200" rx="24" fill="url(#bg)"/>
  <g transform="translate(56, 46)">
    <rect width="108" height="108" rx="26" fill="#172554" stroke="#60A5FA" stroke-opacity="0.35"/>
    <path fill="url(#prism)" d="{PRISM_BODY}"/>
    <path fill="#67E8F9" d="{ORBIT_FIN}"/>
    <path fill="#E0F2FE" d="{CORE_BELLY}"/>
    <path fill="#A5F3FC" d="{SATELLITE_BUBBLE}"/>
  </g>
  <text x="192" y="96" fill="#F8FAFC" font-family="system-ui,-apple-system,Segoe UI,sans-serif" font-size="42" font-weight="700">AGY Go</text>
  <text x="192" y="134" fill="#93C5FD" font-family="system-ui,-apple-system,Segoe UI,sans-serif" font-size="18">Antigravity CLI Mobile Client &amp; Phone Automation Companion</text>
</svg>
""",
        encoding="utf-8",
    )

    favicon = ROOT / "site" / "share" / "favicon.svg"
    favicon.parent.mkdir(parents=True, exist_ok=True)
    favicon.write_text(
        f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72">
  <path fill="#1E3A8A" d="{TILE_PATH}"/>
  <path fill="#E0F2FE" d="{PRISM_BODY}"/>
  <path fill="#67E8F9" d="{ORBIT_FIN}"/>
  <path fill="#A5F3FC" d="{SATELLITE_BUBBLE}"/>
</svg>
""",
        encoding="utf-8",
    )
    mist = ((23, 37, 84), (37, 99, 235), (240, 249, 255), (147, 197, 253), (103, 232, 249))
    write_png(ROOT / "site" / "share" / "apple-touch-icon.png", 180, 180, render_brand_tile_rgba(180, *mist, rounded=True))


def main():
    generate_brand_svgs()
    generate_launcher_icons()
    generate_star_picture()
    generate_orbit_pulse_sprites()
    generate_orbit_bot_pet()
    generate_docs_and_site_assets()
    print("Generated original AGY Go assets cleanly.")


if __name__ == "__main__":
    main()
