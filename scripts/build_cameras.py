# -*- coding: utf-8 -*-
"""把 APK 提取的原始 cameras.json 清洗为站点使用的 data/cameras.json。

用法：python scripts/build_cameras.py [源文件路径] [版本号]
默认源文件路径：../apk_extract/res/raw/cameras.json
"""
import json
import os
import re
import sys
from datetime import datetime, timezone, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
SITE_ROOT = os.path.dirname(HERE)
DEFAULT_SRC = os.path.join(os.path.dirname(SITE_ROOT), "apk_extract", "res", "raw", "cameras.json")

DIR_BEARING = {
    "北": 0, "东北": 45, "东": 90, "东南": 135,
    "南": 180, "西南": 225, "西": 270, "西北": 315,
}
DIR_TOKEN = r"(?:东北|东南|西北|西南|东|西|南|北)"
RE_ARROW = re.compile(r"(%s)(?:向|往)(%s)" % (DIR_TOKEN, DIR_TOKEN))
RE_BOTH = re.compile(r"(东西|南北)双向")
RE_DISTRICT = re.compile(r"^\s*([\u4e00-\u9fa5]{2,5}?(?:区|县|城区|开发区|机场))")
INACTIVE_WORDS = ("不拍了", "已拆除", "已拆", "停用", "失效", "作废")


def parse_dirs(name):
    """返回摄像头抓拍的行进方向方位角列表（度，0=北 90=东），空列表表示未知/双向。"""
    dirs = []
    m = RE_BOTH.search(name)
    if m:
        return [0, 180] if m.group(1) == "南北" else [90, 270]
    m = RE_ARROW.search(name)
    if m:
        return [DIR_BEARING[m.group(2)]]
    # 兼容“由南向北 / 自西向东 / 南往北”
    m = re.search(r"(?:由|自)?(%s)(?:向|往)(%s)" % (DIR_TOKEN, DIR_TOKEN), name)
    if m:
        return [DIR_BEARING[m.group(2)]]
    return dirs


def clean(src_path, version):
    raw = json.load(open(src_path, encoding="utf-8"))
    rows = raw["data"] if isinstance(raw, dict) else raw

    seen = set()
    out = []
    dropped = {"dup": 0, "bad": 0}

    for i, x in enumerate(rows):
        name = str(x.get("name") or "").strip()
        try:
            lng = float(x["lng"])
            lat = float(x["lat"])
        except Exception:
            dropped["bad"] += 1
            continue
        if not (39.3 < lat < 41.3 and 115.2 < lng < 117.7):
            dropped["bad"] += 1
            continue

        content = str(x.get("content") or "")
        m = re.search(r"(\d+)\.html", content)
        cid = m.group(1) if m else "x%d" % i
        if cid in seen:
            dropped["dup"] += 1
            continue
        seen.add(cid)

        text = str(x.get("text") or "").strip()
        ctype = x.get("type")
        scope = ""
        if "六环外" in name or ctype == 6:
            scope = "outer"
        elif "六环内" in name:
            scope = "inner"

        peak = bool(ctype == 11 or "高峰" in name)
        trial = "试用期" in name
        inactive = bool(ctype == 66 or any(w in name for w in INACTIVE_WORDS) or any(w in text for w in INACTIVE_WORDS))

        dm = RE_DISTRICT.match(name)
        if dm:
            district = dm.group(1)
        else:
            district = name.split(" ")[0][:6] if name else ""

        item = {
            "id": cid,
            "name": name or ("摄像头 %s" % cid),
            "lng": round(lng, 6),
            "lat": round(lat, 6),
            "type": ctype,
            "tag": x.get("tag", 0),
        }
        if text:
            item["text"] = text
        if scope:
            item["scope"] = scope
        dirs = parse_dirs(name)
        if dirs:
            item["dirs"] = dirs
        if peak:
            item["peak"] = True
        if trial:
            item["trial"] = True
        if inactive:
            item["inactive"] = True
        if district:
            item["district"] = district
        out.append(item)

    tz = timezone(timedelta(hours=8))
    doc = {
        "version": version,
        "updatedAt": datetime.now(tz).strftime("%Y-%m-%dT%H:%M:%S+08:00"),
        "source": "车进京 v2025.10 样本 res/raw/cameras.json 清洗去重（个人自用）",
        "count": len(out),
        "stats": {
            "peak": sum(1 for c in out if c.get("peak")),
            "outer": sum(1 for c in out if c.get("scope") == "outer"),
            "trial": sum(1 for c in out if c.get("trial")),
            "inactive": sum(1 for c in out if c.get("inactive")),
            "withDirection": sum(1 for c in out if c.get("dirs")),
        },
        "data": out,
    }
    return doc, dropped, len(rows)


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_SRC
    version = sys.argv[2] if len(sys.argv) > 2 else "2026-12-17.1"
    doc, dropped, total = clean(src, version)
    data_dir = os.path.join(SITE_ROOT, "data")
    os.makedirs(data_dir, exist_ok=True)
    with open(os.path.join(data_dir, "cameras.json"), "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(data_dir, "version.json"), "w", encoding="utf-8") as f:
        json.dump({"version": doc["version"], "updatedAt": doc["updatedAt"], "count": doc["count"]}, f, ensure_ascii=False)
    size = os.path.getsize(os.path.join(data_dir, "cameras.json"))
    print("total=%d kept=%d dropped=%s size=%.1fKB version=%s" % (total, doc["count"], dropped, size / 1024, version))
    print("stats:", doc["stats"])


if __name__ == "__main__":
    main()
