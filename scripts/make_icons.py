# -*- coding: utf-8 -*-
"""生成站点使用 SVG 图标（圆点 + 应用图标），全部为纯文本，便于通过 GitHub 网页/接口上传。"""
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ICONS = os.path.join(os.path.dirname(HERE), "icons")

COLORS = {"blue": "#1677ff", "orange": "#ff7a00", "teal": "#0e9f8a", "gray": "#9aa4b2"}

DOT_SVG = """<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">
  <circle cx="24" cy="25" r="19" fill="rgba(0,0,0,.18)"/>
  <circle cx="24" cy="24" r="18" fill="{color}" stroke="#ffffff" stroke-width="5"/>
</svg>
"""

APP_ICON_SVG = """<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2b8bff"/>
      <stop offset="1" stop-color="#0958d9"/>
    </linearGradient>
  </defs>
  <rect x="10" y="10" width="492" height="492" rx="112" fill="url(#g)"/>
  <ellipse cx="256" cy="450" rx="98" ry="16" fill="rgba(255,255,255,.28)"/>
  <path d="M256 88c-66 0-120 54-120 120 0 90 120 212 120 212s120-122 120-212c0-66-54-120-120-120z" fill="#ffffff"/>
  <circle cx="256" cy="208" r="54" fill="#ffffff"/>
  <circle cx="256" cy="208" r="36" fill="#1677ff"/>
  <circle cx="244" cy="196" r="12" fill="rgba(255,255,255,.55)"/>
</svg>
"""


def main():
    os.makedirs(ICONS, exist_ok=True)
    for name, color in COLORS.items():
        with open(os.path.join(ICONS, "dot-%s.svg" % name), "w", encoding="utf-8") as f:
            f.write(DOT_SVG.format(color=color))
    with open(os.path.join(ICONS, "icon.svg"), "w", encoding="utf-8") as f:
        f.write(APP_ICON_SVG)
    print("SVG icons generated in", ICONS)


if __name__ == "__main__":
    main()
