// Isolated game preview. High scores come from the production leaderboard API.
"use strict";
(() => {
  const uiPreference = "1to50.ui";
  if (new URLSearchParams(location.search).get("ui") === "modern") {
    localStorage.setItem(uiPreference, "modern");
    history.replaceState(null, "", "/");
  } else if (localStorage.getItem(uiPreference) === "classic") {
    location.replace("/classic/");
    return;
  }
  const W = 320, H = 480;

  // ================================================================ 文字(系统字体)
  // 原版界面里的按钮字/标签字都是出图时描好边的粗体字。这里按从图集量出的字高、字宽, 用系统字体重画:
  // sysText(字体, 文本, 目标宽度, 目标总宽) 先逐字量宽, 再按需整体横向压缩(不超过目标宽度)或拉开字距(撑到目标总宽),
  // 返回 w 与 draw(tg, how);how 以 tg 为 this 收到 (字符, x), 由调用方决定 fill 还是 stroke。
  const SANS = 'Arial, "Helvetica Neue", Helvetica, "Liberation Sans", sans-serif';
  const SERIF = '"Times New Roman", Times, "Liberation Serif", Georgia, serif';
  const ROUNDED = '"Arial Rounded MT Bold", "Helvetica Rounded", "Nunito", Verdana, Arial, sans-serif';
  function sysText(font, text, maxW, spreadW) {
    ctx.save();
    ctx.font = font;
    const adv = [];
    let nat = 0;
    for (let i = 0; i < text.length; i++) { const a = ctx.measureText(text[i]).width; adv.push(a); nat += a; }
    ctx.restore();
    const k = maxW && nat > maxW ? maxW / nat : 1;
    const extra = spreadW && text.length > 1 ? Math.max(0, spreadW - nat * k) / (text.length - 1) : 0;
    return {
      w: nat * k + extra * (text.length - 1),
      draw(tg, how) {
        tg.save();
        tg.font = font;
        tg.textAlign = "left";
        tg.textBaseline = "alphabetic";
        tg.scale(k, 1);
        let x = 0;
        for (let i = 0; i < text.length; i++) { how.call(tg, text[i], x); x += adv[i] + extra; }
        tg.restore();
      }
    };
  }
  // 把 sysText 的结果放到 (x, y) 处画出来: stroke=true 时用 tg 当前的描边样式
  function pen(t, x, y, stroke) {
    return (tg) => {
      tg.save();
      tg.translate(x, y);
      t.draw(tg, stroke ? function (ch, px) { this.strokeText(ch, px, 0); } : function (ch, px) { this.fillText(ch, px, 0); });
      tg.restore();
    };
  }

  // ================================================================ 画布与光栅缓存
  const canvas = document.getElementById("u50t-stage");
  const ctx = canvas.getContext("2d", { alpha: false });
  const wrap = document.getElementById("u50t-wrap");
  const gameActions = document.getElementById("u50t-game-actions");
  let S = 1;                       // 设备像素 / 逻辑像素
  let rasters = new Map();

  const GAME_HEADER_HEIGHT = 52;
  const viewport = { x: 0, y: 0, extraHeight: 0 };

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const { width, height } = wrap.getBoundingClientRect();
    if (width <= 0 || height <= 0) return;
    const style = getComputedStyle(wrap);
    const top = parseFloat(style.paddingTop);
    const left = parseFloat(style.paddingLeft);
    const safeWidth = Math.max(1, width - left - parseFloat(style.paddingRight));
    const safeHeight = Math.max(1, height - top - parseFloat(style.paddingBottom));
    const scale = Math.min(safeWidth / W, safeHeight / H);
    const next = scale * dpr;
    const pixelWidth = Math.max(1, Math.round(width * dpr));
    const pixelHeight = Math.max(1, Math.round(height * dpr));

    viewport.x = (left + (safeWidth - W * scale) / 2) * pixelWidth / width;
    viewport.y = top * pixelHeight / height;
    viewport.extraHeight = Math.max(0, safeHeight / scale - H);
    const sideInset = 12 * scale;
    gameActions.style.setProperty("--actions-left", (left + (safeWidth - W * scale) / 2 + sideInset) + "px");
    gameActions.style.setProperty("--actions-right", (width - left - (safeWidth + W * scale) / 2 + sideInset) + "px");
    const headerCenter = GAME_HEADER_HEIGHT * scale / 2;
    gameActions.style.setProperty("--actions-top", (top + Math.max(0, headerCenter - 22)) + "px");
    if (next !== S) {
      S = next;
      rasters = new Map();
    }
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    gameSc?.layout(viewport.extraHeight);
    app.dirty = true;
  }

  function sceneTop(scene) {
    return viewport.y + (scene === menuSc ? viewport.extraHeight * S / 2 : 0);
  }

  function mkCanvas(w, h) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }
  function shrink(img, w, h) {
    const c = mkCanvas(w, h);
    const g = c.getContext("2d");
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    g.drawImage(img, 0, 0, c.width, c.height);
    return c;
  }
  // 发光:逐次减半再放大(盒式模糊 + 双线性), 不依赖 ctx.filter, 各浏览器结果一致
  function soften(src, box, stretch) {
    let cur = src;
    let n = Math.max(0, Math.floor(Math.log(box) / Math.LN2));
    while (n-- > 0 && cur.width > 2 && cur.height > 2) cur = shrink(cur, cur.width / 2, cur.height / 2);
    if (stretch > 1 && cur.width > 4) cur = shrink(cur, cur.width / stretch, cur.height);
    if (cur === src) return src;
    return shrink(cur, src.width, src.height);
  }
  // 光栅缓存:paint 在逻辑坐标里作画, 结果按当前缩放 S 栅格化一次, 之后逐帧直接贴图
  function raster(key, w, h, pad, paint) {
    const hit = rasters.get(key);
    if (hit) return hit;
    const lw = w + 2 * pad, lh = h + 2 * pad;
    const c = mkCanvas(lw * S, lh * S);
    c.pad = pad; c.lw = lw; c.lh = lh;
    const cg = c.getContext("2d");
    cg.scale(c.width / lw, c.height / lh);
    cg.translate(pad, pad);
    paint(cg, {
      // glow(半径, 颜色, 强度, 绘制函数, 横向拉伸): 把图形模糊后垫在下面
      glow(radius, color, alpha, draw, stretch) {
        const t = mkCanvas(c.width, c.height);
        const tg = t.getContext("2d");
        tg.scale(c.width / lw, c.height / lh);
        tg.translate(pad, pad);
        tg.fillStyle = color;
        tg.strokeStyle = color;
        draw(tg);
        const soft = soften(t, radius * 2 * (c.width / lw), stretch || 1);
        cg.save();
        cg.setTransform(1, 0, 0, 1, 0, 0);
        cg.globalAlpha = alpha;
        cg.drawImage(soft, 0, 0);
        cg.restore();
      }
    });
    rasters.set(key, c);
    return c;
  }
  function rr(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.lineTo(x + w - r, y); g.arcTo(x + w, y, x + w, y + r, r);
    g.lineTo(x + w, y + h - r); g.arcTo(x + w, y + h, x + w - r, y + h, r);
    g.lineTo(x + r, y + h); g.arcTo(x, y + h, x, y + h - r, r);
    g.lineTo(x, y + r); g.arcTo(x, y, x + r, y, r);
    g.closePath();
  }

  // ================================================================ 节点与修改器(对应 AndEngine 的 Entity / IEntityModifier)
  // 对应原版引擎的两个事实:容器节点(层/自定义 Entity)不做坐标变换, 叶子节点一律用舞台绝对坐标;
  // alpha 只作用于节点自身, 不向子节点继承;缩放/旋转默认以自身中心为锚点。
  class Node {
    constructor(w, h, paint) {
      this.x = 0; this.y = 0; this.w = w; this.h = h;
      this.alpha = 1; this.sx = 1; this.sy = 1; this.rot = 0;
      this.scx = w / 2; this.scy = h / 2;      // 缩放中心(局部坐标)
      this.rcx = w / 2; this.rcy = h / 2;      // 旋转中心(局部坐标)
      this.visible = true;
      this.children = [];
      this.mods = [];
      this.paint = paint;
    }
    add(c) { this.children.push(c); return c; }
    remove(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); }
    setPosition(x, y) { this.x = x; this.y = y; }
    setScale(sx, sy) { this.sx = sx; this.sy = sy === undefined ? sx : sy; }
    setScaleCenter(x, y) { this.scx = x; this.scy = y; }
    setRotationCenter(x, y) { this.rcx = x; this.rcy = y; }
    clearShapeModifiers() { this.mods.length = 0; }
    addShapeModifier(m) { this.mods.push(m); }
    update(dt) {
      if (this.mods.length) {
        const list = this.mods.slice();
        for (const m of list) m.update(dt, this);
        this.mods = this.mods.filter((m) => !m.finished);
      }
      for (const c of this.children) c.update(dt);
    }
    draw(g) {
      if (!this.visible) return;
      g.save();
      const moving = this.mods.length > 0;
      g.translate(moving ? this.x : Math.round(this.x * S) / S, moving ? this.y : Math.round(this.y * S) / S);
      if (this.rot) {
        g.translate(this.rcx, this.rcy); g.rotate(this.rot * Math.PI / 180); g.translate(-this.rcx, -this.rcy);
      }
      if (this.sx !== 1 || this.sy !== 1) {
        g.translate(this.scx, this.scy); g.scale(this.sx, this.sy); g.translate(-this.scx, -this.scy);
      }
      if (this.paint) {
        const a = g.globalAlpha;
        g.globalAlpha = a * this.alpha;
        this.paint(g);
        g.globalAlpha = a;
      }
      for (const c of this.children) c.draw(g);
      g.restore();
    }
  }
  class Mod {
    constructor(d) { this.d = d; this.t = 0; this.finished = false; }
    reset() { this.t = 0; this.finished = false; }
    progress(dt) { this.t += dt; return Math.min(1, this.t / this.d); }
  }
  class DelayMod extends Mod { update(dt) { if (this.progress(dt) >= 1) this.finished = true; } }
  class AlphaMod extends Mod {
    constructor(d, a, b) { super(d); this.a = a; this.b = b; }
    update(dt, n) { const p = this.progress(dt); n.alpha = this.a + (this.b - this.a) * p; if (p >= 1) this.finished = true; }
  }
  // MoveModifier(时长, 起点x, 终点x, 起点y, 终点y)
  class MoveMod extends Mod {
    constructor(d, fx, tx, fy, ty) { super(d); this.fx = fx; this.tx = tx; this.fy = fy; this.ty = ty; }
    update(dt, n) {
      const p = this.progress(dt);
      n.x = this.fx + (this.tx - this.fx) * p;
      n.y = this.fy + (this.ty - this.fy) * p;
      if (p >= 1) this.finished = true;
    }
  }
  class ScaleMod extends Mod {
    constructor(d, a, b) { super(d); this.a = a; this.b = b; }
    update(dt, n) { const p = this.progress(dt); n.setScale(this.a + (this.b - this.a) * p); if (p >= 1) this.finished = true; }
  }
  class RotationMod extends Mod {
    constructor(d, a, b) { super(d); this.a = a; this.b = b; }
    update(dt, n) { const p = this.progress(dt); n.rot = this.a + (this.b - this.a) * p; if (p >= 1) this.finished = true; }
  }
  class ParallelMod {
    constructor(items) { this.items = items; this.finished = false; }
    reset() { this.finished = false; for (const m of this.items) m.reset(); }
    update(dt, n) {
      let done = true;
      for (const m of this.items) { if (!m.finished) m.update(dt, n); if (!m.finished) done = false; }
      this.finished = done;
    }
  }
  // SequenceShapeModifier:onSub(索引) 在"上一个子修改器结束且还有下一个"时触发(索引自增之后), 不会对最后一步触发
  class SequenceMod {
    constructor(items, onFinished, onSub) { this.items = items; this.i = 0; this.onFinished = onFinished; this.onSub = onSub; this.finished = false; }
    reset() { this.i = 0; this.finished = false; for (const m of this.items) m.reset(); }
    update(dt, n) {
      if (this.finished) return;
      this.items[this.i].update(dt, n);
      if (this.items[this.i].finished) {
        this.i++;
        if (this.i < this.items.length) { if (this.onSub) this.onSub(this.i); }
        else { this.finished = true; if (this.onFinished) this.onFinished(); }
      }
    }
  }
  class LoopMod {
    constructor(mod) { this.mod = mod; this.finished = false; }
    reset() { this.finished = false; this.mod.reset(); }
    update(dt, n) { this.mod.update(dt, n); if (this.mod.finished) this.mod.reset(); }
  }

  function sprite(x, y, w, h, key, paint, pad) {
    const n = new Node(w, h, (g) => { const c = raster(key, w, h, pad || 0, paint); g.drawImage(c, -c.pad, -c.pad, c.lw, c.lh); });
    n.setPosition(x, y);
    return n;
  }
  // TiledSprite:tiles[i] 是第 i 帧的绘制函数, setTile 切换
  function tiled(x, y, w, h, key, tiles, pad) {
    const n = new Node(w, h, (g) => { const c = raster(key + ":" + n.tile, w, h, pad || 0, tiles[n.tile]); g.drawImage(c, -c.pad, -c.pad, c.lw, c.lh); });
    n.setPosition(x, y);
    n.tile = 0;
    n.setTile = (i) => { n.tile = i; };
    return n;
  }
  function screenShade() {
    return new Node(0, 0, (g) => {
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.fillStyle = "#000000";
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.restore();
    });
  }

  // ChangeableText 的替身(原版用默认粗体 14px 白字, 左上角对齐)
  function textNode(x, y, getText) {
    const n = new Node(150, 16, (g) => {
      const t = getText();
      if (!t) return;
      g.font = 'bold 14px -apple-system, "Helvetica Neue", Arial, sans-serif';
      g.textBaseline = "top";
      g.fillStyle = "#FFFFFF";
      g.fillText(t, 0, 0);
    });
    n.setPosition(x, y);
    return n;
  }

  // ================================================================ 绘制函数(全部程序化重绘)
  // 背景独立填满画布，前景按钮和棋盘按安全区域等比布局。
  function paintBackground(g) {
    const base = g.createLinearGradient(0, 0, 0, H * 0.6);
    base.addColorStop(0, "#081421");
    base.addColorStop(1, "#102431");
    g.fillStyle = base;
    g.fillRect(0, 0, W, H);
    g.fillStyle = "rgba(0,0,0,0.14)";
    for (let y = 0; y < H; y += 6) for (let x = ((y / 6) % 2) * 6; x < W; x += 12) g.fillRect(x, y, 6, 6);
    const arc = (c) => { g.beginPath(); g.moveTo(319, 52); g.quadraticCurveTo(c, 330, 203, 480); };
    g.save();
    arc(300); g.lineTo(W, H); g.lineTo(W, 52); g.closePath(); g.clip();
    const lg = g.createRadialGradient(330, 250, 20, 330, 250, 320);
    lg.addColorStop(0, "rgba(70,170,190,0.30)");
    lg.addColorStop(1, "rgba(10,40,60,0.02)");
    g.fillStyle = lg;
    g.fillRect(0, 0, W, H);
    g.restore();
    g.lineWidth = 1.5; g.strokeStyle = "rgba(160,230,240,0.22)"; arc(300); g.stroke();
    g.lineWidth = 1; g.strokeStyle = "rgba(0,0,0,0.30)"; arc(303); g.stroke();
    const rg = g.createRadialGradient(160, 52, 2, 160, 52, 130);
    rg.addColorStop(0, "rgba(70,210,200,0.30)");
    rg.addColorStop(1, "rgba(70,210,200,0)");
    g.fillStyle = rg;
    g.fillRect(20, 52, 290, 160);
  }

  function paintGameHeader(g, env) {
    g.fillStyle = "#070D0F";
    g.fillRect(0, 0, W, 52);
    g.fillStyle = "#4C4C4C";
    for (let j = 0; j < 9; j++) for (let i = 0; i < 63; i++) g.fillRect(3 + 5 * i, 5 + 5 * j, 2, 2);
    paintLed(g, env, LED_STRIP, 2.5, 4.5, false, [5, 5]);
  }

  // ---- LED 点阵 ----
  // 原版标题是 219×81 的 LED 面板: 外圈青蓝光、钢蓝色边框、深色点阵底; 字形位置按图集逐像素量得(格距 5.1×5.2, 点 3×3)
  const LED_GLYPH = {
    "1": { c: 4.1, j: 0, color: "#8FFEC8", rows: ["###", "###", "###", "###", "###", "###", "###", "###", "###", "###", "###"] },
    t: { c: 12, j: 3, color: "#6DD8FF", rows: ["##.", "##.", "##.", "###", "##.", "##.", "##.", "##."] },
    o: { c: 15, j: 5, color: "#6DD8FF", rows: ["###", "#.#", "#.#", "#.#", "#.#", "###"] },
    "5": { c: 21.6, j: 0, color: "#8FFEC8", rows: ["######", "#####.", "##....", "##....", "######", "....##", "....##", "....##", "##..##", "##..##", ".#####"] },
    "0": { c: 30, j: 0, color: "#8FFEC8", rows: ["#####", "#...#", "#...#", "#...#", "#...#", "#...#", "#...#", "#...#", "#...#", "#...#", "#####"] }
  };
  // 游戏界面顶栏(52px 高, 9 行点)里的 "1 to 50": 格距 5, 对齐底图上的未点亮小点
  const LED_STRIP = [
    { c: 19, j: 0, color: "#8FFEC8", rows: ["###", "###", "###", "###", "###", "###", "###", "###", "###"] },
    { c: 24, j: 2, color: "#6DD8FF", rows: ["###", ".#.", ".#.", ".#.", ".#.", ".#.", ".#."] },
    { c: 28, j: 3, color: "#6DD8FF", rows: ["###", "#.#", "#.#", "#.#", "#.#", "###"] },
    { c: 33, j: 0, color: "#8FFEC8", rows: ["######", "#####.", "##....", "##....", "######", "....##", "....##", "....##", "######"] },
    { c: 40, j: 0, color: "#8FFEC8", rows: ["#####", "#...#", "#...#", "#...#", "#...#", "#...#", "#...#", "#...#", "#####"] }
  ];
  // 菜单标题 6 帧: 空 → 1 → 1 to → 1 to 5 → 1 to 50 → 全亮提亮; animate([500,500,500,500,3000,500], 循环)
  const TITLE_DUR = [0.5, 0.5, 0.5, 0.5, 3, 0.5];
  function paintLed(g, env, items, ox, oy, boost, pitch) {
    const dx = pitch ? pitch[0] : 5.1, dy = pitch ? pitch[1] : 5.2;
    const rects = [];
    for (const it of items) it.rows.forEach((row, r) => {
      for (let c = 0; c < row.length; c++) if (row[c] === "#") rects.push([ox + (it.c + c) * dx, oy + (it.j + r) * dy, it.color]);
    });
    const all = (tg) => { for (const r of rects) tg.fillRect(r[0], r[1], 3, 3); };
    env.glow(3.5, "#C8FFF2", boost ? 0.8 : 0.6, all);
    for (const r of rects) { g.fillStyle = r[2]; g.fillRect(r[0], r[1], 3, 3); }
    if (boost) { g.fillStyle = "rgba(255,255,255,0.35)"; all(g); }
  }
  function paintTitle(g, env, frame) {
    const outline = (gg) => rr(gg, 2.5, 2.5, 214, 76, 10);
    env.glow(3, "#64D1FF", 0.9, (tg) => { outline(tg); tg.lineWidth = 2.5; tg.stroke(); });
    outline(g); g.lineWidth = 1; g.strokeStyle = "rgba(100,209,255,0.95)"; g.stroke();
    rr(g, 5, 5, 209, 71, 8); g.fillStyle = "rgba(116,146,168,0.73)"; g.fill();
    rr(g, 6.5, 6.5, 206, 68, 7); g.lineWidth = 1; g.strokeStyle = "rgba(104,211,255,0.3)"; g.stroke();
    g.fillStyle = "rgba(159,254,200,0.55)";
    g.fillRect(8, 8, 203, 1); g.fillRect(8, 71, 203, 1);
    rr(g, 11, 11, 197, 59, 5); g.fillStyle = "#0B0F11"; g.fill();
    g.fillStyle = "rgba(104,211,255,0.5)"; g.lineWidth = 1; g.stroke();
    g.fillStyle = "#4C4C4C";
    for (let j = 0; j < 11; j++) for (let i = 0; i < 39; i++) g.fillRect(12 + i * 5.1, 12 + j * 5.2, 3, 3);
    const items = [];
    if (frame >= 1) items.push(LED_GLYPH["1"]);
    if (frame >= 2) items.push(LED_GLYPH.t, LED_GLYPH.o);
    if (frame >= 3) items.push(LED_GLYPH["5"]);
    if (frame >= 4) items.push(LED_GLYPH["0"]);
    if (items.length) paintLed(g, env, items, 12, 12, frame === 5);
  }

  // ---- 主菜单按钮 ----
  const LABEL_POS = {
    "开始游戏": { icon: 10, tx: 25, base: 25, size: 21, dx: 2 },
    "设置": { icon: 10, tx: 25, base: 27, size: 21, dx: 2 },
    "排行榜": { icon: 10, tx: 25, base: 27, size: 21, dx: 2 },
  };
  const LABEL = {
    normal: { body: "rgba(198,208,209,0.97)", edge: "rgba(232,240,241,0.9)", line: "rgba(156,189,236,0.7)", glow: "#73A5FD", wide: "#6DA1FF", r: 2, a: 0.8, wr: 5, wa: 0.45 },
    pressed: { body: "#D6D9E2", edge: "rgba(255,255,255,0.9)", line: "rgba(166,229,245,0.7)", glow: "#6DE2FF", r: 9, a: 0.8 },
  };
  // 图标: 上下左右四颗小菱形(蓝) + 一圈青蓝光
  function labelIcon(g, env, cx, cy) {
    const each = (gg, r) => { for (const [ox, oy] of [[0, -4.6], [-4.6, 0], [4.6, 0], [0, 4.6]]) {
      gg.beginPath(); gg.moveTo(cx + ox, cy + oy - r); gg.lineTo(cx + ox + r, cy + oy); gg.lineTo(cx + ox, cy + oy + r); gg.lineTo(cx + ox - r, cy + oy); gg.closePath();
    } };
    const glow = (tg, r) => { each(tg, r); tg.fill(); };
    env.glow(8, "#82D2FF", 0.6, (tg) => glow(tg, 2.6));
    env.glow(3, "#82D2FF", 1, (tg) => glow(tg, 2.6));
    glow(g, 2.4); g.fillStyle = "#5A8FD6"; g.fill();
    each(g, 1.3); g.fillStyle = "#2B5EC0"; g.fill();
  }
  function paintLabel(g, env, tw, th, text, st) {
    const p = LABEL_POS[text];
    const pressed = st === LABEL.pressed;
    const t = sysText("bold " + p.size + "px " + SANS, text, tw - p.tx - 7);
    const contentLeft = p.icon - 7;
    const inset = (tw - (p.tx + t.w - contentLeft)) / 2 - contentLeft;
    const x0 = inset + p.tx + (pressed ? p.dx : 0);
    const face = pen(t, x0, p.base, false), ink = pen(t, x0, p.base, true);
    labelIcon(g, env, inset + p.icon, p.base - 8);
    if (st.wide) env.glow(st.wr, st.wide, st.wa, face);
    env.glow(st.r, st.glow, st.a, face);
    // 字外 1px 亮边 + 1px 蓝描边
    g.lineJoin = "round";
    g.lineWidth = 5; g.strokeStyle = st.line; ink(g);
    g.lineWidth = 3; g.strokeStyle = st.edge; ink(g);
    g.fillStyle = st.body;
    face(g);
  }
  function paintSmallLabel(g, env, tw, th, text, target) {
    const t = sysText("15px " + SANS, text, target, target);
    const face = pen(t, (tw - t.w) / 2, 18, false);
    env.glow(5, "#6DE2FF", 0.5, face);
    g.fillStyle = "#F4FAFA";
    face(g);
  }

  // ---- 数字 ----
  // 格子数字: 圆头粗体，居中绘制并加薄荷绿描边。
  function paintDigit(g, env, d, w, h, font, base, line, lw, body) {
    const t = sysText(font, String(d));
    const face = pen(t, (w - t.w) / 2, base, false);
    const ink = pen(t, (w - t.w) / 2, base, true);
    env.glow(3, "#3DFFE6", 0.8, face);
    g.lineJoin = "round"; g.lineWidth = lw; g.strokeStyle = line;
    ink(g);
    g.fillStyle = body;
    face(g);
  }
  // 用独立配色绘制七段码，只点亮当前数字需要的笔画。
  const SEG_MAP = ["abcdef", "bc", "abged", "abgcd", "fgbc", "afgcd", "afgedc", "abc", "abcdefg", "abcdfg"];
  const SEG_LINE = { a: [6, 5, 26, 5], g: [6, 25, 26, 25], d: [6, 45, 26, 45], f: [5, 10, 5, 20], b: [27, 10, 27, 20], e: [5, 30, 5, 40], c: [27, 30, 27, 40] };
  function paintSeg(g, env, d) {
    g.lineCap = "round";
    g.lineWidth = 3.5;
    g.strokeStyle = "#ffb180";
    for (const segment of SEG_MAP[d]) {
      const [x1, y1, x2, y2] = SEG_LINE[segment];
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2, y2);
      g.stroke();
    }
  }
  function paintCoralDot(g) {
    g.fillStyle = "#ffb180";
    g.fillRect(4.5, 4.5, 5, 5);
  }

  // 格子底框 60×60: 1px 白线 + 两侧薄荷绿渐隐, 内部透明(逐圈填色, 模拟图集里 5px 宽的描边截面)
  // 环形带: 外圈圆角矩形 + 内圈圆角矩形作为同一路径的两个子路径, 奇偶填充(rr 会重置路径, 所以这里手工加子路径)
  function ring(g, x0, y0, x1, y1, r, t) {
    const sub = (x, y, w, h, q) => {
      g.moveTo(x + q, y);
      g.lineTo(x + w - q, y); g.arcTo(x + w, y, x + w, y + q, q);
      g.lineTo(x + w, y + h - q); g.arcTo(x + w, y + h, x + w - q, y + h, q);
      g.lineTo(x + q, y + h); g.arcTo(x, y + h, x, y + h - q, q);
      g.lineTo(x, y + q); g.arcTo(x, y, x + q, y, q);
      g.closePath();
    };
    g.beginPath();
    sub(x0, y0, x1 - x0, y1 - y0, r);
    sub(x0 + t, y0 + t, x1 - x0 - 2 * t, y1 - y0 - 2 * t, Math.max(0, r - t));
    g.fill("evenodd");
  }
  function paintCellOutline(g, env) {
    env.glow(2, "#A1FFF3", 0.12, (tg) => { ring(tg, 4, 0, 58, 54, 6, 2); tg.fill("evenodd"); });
    g.save();
    g.beginPath(); g.rect(0, 0, 60, 60); g.clip();
    const bands = ["rgba(61,255,230,0.06)", "rgba(48,255,228,0.21)", "rgba(151,255,242,0.55)", "rgba(255,255,255,0.77)", "rgba(98,255,235,0.41)", "rgba(126,255,239,0.30)"];
    bands.forEach((c, i) => { g.fillStyle = c; ring(g, 2 + i, -2 + i, 60 - i, 56 - i, 8 - i, 1); });
    g.restore();
  }
  // 提示亮块 60×60: 半透明薄荷绿填充 + 发亮的浅色边框
  function paintCellLight(g, env) {
    const fills = [
      [1, 0, 59, 58, 8, "rgba(61,255,230,0.25)"], [2, 1, 58, 57, 7, "rgba(48,255,228,0.69)"], [3, 2, 57, 56, 6, "rgba(151,255,242,0.98)"],
      [4, 3, 56, 55, 5, "#FFFFFF"], [5, 4, 55, 54, 4, "rgba(120,255,238,0.95)"], [7, 6, 53, 52, 3, "rgba(161,255,243,0.40)"]
    ];
    for (const [x0, y0, x1, y1, r, c] of fills) { rr(g, x0, y0, x1 - x0, y1 - y0, r); g.fillStyle = c; g.fill(); }
  }
  // ---- 倒计时 / go! / Game Over(衬线体美术字, 白字 + 白色横向光带) ----
  function paintReady(g, env, text, w, h) {
    const t = sysText("bold 127px " + SERIF, text);
    const face = pen(t, (w - t.w) / 2, h - 5.5, false);
    env.glow(5, "#FFFFFF", 0.8, face);
    g.fillStyle = "#FFFFFF";
    face(g);
  }
  function paintGo(g, env) {
    const t = sysText("italic bold 108px " + SERIF, "go!", 83);
    const face = pen(t, 57.5 - t.w / 2, 72, false);
    env.glow(4, "#FFFFFF", 0.85, face, 3);
    g.fillStyle = "#FFFFFF";
    face(g);
  }
  function paintGameOver(g, env) {
    const a = sysText("italic 48px " + SERIF, "Game", 110), b = sysText("italic 64px " + SERIF, "Over", null, 149);
    const face = (tg) => { pen(a, 40, 48, false)(tg); pen(b, 17, 98, false)(tg); };
    env.glow(4, "#FFFFFF", 0.85, face, 2.5);
    g.fillStyle = "#FFFFFF";
    face(g);
  }
  const DIGIT26 = [], SEG = [];
  for (let d = 0; d < 10; d++) {
    DIGIT26.push((g, env) => paintDigit(g, env, d, 26, 31, "bold 34px " + ROUNDED, 30, "rgba(67,255,231,0.55)", 2.2, "rgba(255,255,255,0.92)"));
    SEG.push((g, env) => paintSeg(g, env, d));
  }

  // ================================================================ 场景脚手架
  function newScene(name) {
    const sc = { name, root: new Node(W, H, null), layers: [], areas: [], updaters: [], onDown: null, enterFinish() {} };
    sc.layer = () => { const l = new Node(0, 0, null); sc.root.add(l); sc.layers.push(l); return l; };
    return sc;
  }
  // 最上层的整屏黑块: ChangeScene 用它做 0.5s 淡入 / 0.5s 淡出
  function finishScene(sc) {
    sc.black = screenShade();
    sc.black.visible = false;
    sc.root.add(sc.black);
  }
  // TiledSprite 按钮: 挂到 layer 上并登记为点击区域; press 切到按下帧, release 切回, 抬起时无论指针在哪都触发 onTap(与原版一致)
  function button(layer, sc, key, x, y, w, h, tiles, onTap, pad) {
    const n = tiled(x, y, w, h, key, tiles, pad);
    layer.add(n);
    const a = { n, onTap: onTap || null, base: 0 };
    a.press = () => { n.setTile((typeof a.base === "function" ? a.base() : a.base) + 1); };
    a.release = () => { n.setTile(typeof a.base === "function" ? a.base() : a.base); };
    sc.areas.push(a);
    return a;
  }

  function labelButton(layer, scene, key, x, y, width, height, text, onTap) {
    return button(layer, scene, key, x, y, width, height, [
      (g, env) => paintLabel(g, env, width, height, text, LABEL.normal),
      (g, env) => paintLabel(g, env, width, height, text, LABEL.pressed)
    ], onTap, 8);
  }

  // Short synthesized cues. One audio context avoids loading on each tap.
  const soundCues = {
    tap: ["sine", [540], 0.055],
    count: ["triangle", [420], 0.10],
    go: ["triangle", [620, 820], 0.095],
    correct: ["sine", [740, 980], 0.055],
    miss: ["triangle", [190, 140], 0.075],
    finish: ["sine", [520, 660, 880], 0.13]
  };
  let audioContext;
  function unlockAudio() {
    if (!app.sound) return;
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    try {
      audioContext ??= new Audio({ latencyHint: "interactive" });
      if (audioContext.state !== "running") audioContext.resume().catch(() => {});
    } catch {
      // The game remains playable when the browser cannot initialize audio.
    }
  }

  function playSound(cue) {
    if (!app.sound || !audioContext) return;
    if (audioContext.state !== "running") {
      if (cue === "tap") audioContext.resume().then(() => {
        if (audioContext.state === "running") playSound(cue);
      }).catch(() => {});
      return;
    }
    const [wave, pitches, duration] = soundCues[cue];
    const now = audioContext.currentTime;
    for (const [index, pitch] of pitches.entries()) {
      const start = now + index * duration * 0.8;
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = wave;
      oscillator.frequency.value = pitch;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
      oscillator.connect(gain).connect(audioContext.destination);
      oscillator.start(start);
      oscillator.stop(start + duration);
    }
  }

  // ================================================================ 游戏状态与控件
  let game = null;
  const rnd = (n) => Math.floor(Math.random() * n);

  function centiseconds(t) {
    // Absorb floating-point noise at exact hundredths without rounding the display up.
    return Math.floor(t * 100 + 1e-9);
  }

  function setSeg(d, t) {
    const total = centiseconds(t);
    const seconds = Math.floor(total / 100);
    const hundredths = total % 100;
    d[0].setTile(Math.floor(seconds / 100) % 10);
    d[1].setTile(Math.floor(seconds / 10) % 10);
    d[2].setTile(seconds % 10);
    d[3].setTile(Math.floor(hundredths / 10));
    d[4].setTile(hundredths % 10);
  }

  function makeTimer(parent, x, y) {
    const node = new Node(0, 0, null);
    node.setPosition(x, y);
    node.setScale(0.78);
    parent.add(node);
    node.add(sprite(91.5, 38, 14, 14, "coral", paintCoralDot, 6));
    const digits = [0, 32, 64, 100, 132].map((offset) =>
      node.add(tiled(offset, 0, 32, 50, "seg", SEG, 4))
    );
    return { setTimer(t) { setSeg(digits, t); } };
  }
  // AnswerNode(f, f2): 格子中心偏移量; 子节点顺序 个位/十位/底框/提示块
  function makeCell(L, f, f2) {
    const node = new Node(0, 0, null);
    L.add(node);
    const cell = { node, answer: 0, block: false, makeCount: 0, x0: f - 32, y0: f2 - 27 };
    const units = tiled(f - 3, f2 - 17, 26, 31, "d26", DIGIT26, 5);
    const tens = tiled(f - 24, f2 - 17, 26, 31, "d26", DIGIT26, 5);
    const bg = sprite(f - 32, f2 - 27, 60, 60, "cell", paintCellOutline, 8);
    const light = sprite(f - 31, f2 - 29, 60, 60, "cell-light", paintCellLight, 8);
    units.visible = false; tens.visible = false; light.visible = false;
    node.add(units); node.add(tens); node.add(bg); node.add(light);
    cell.units = units; cell.tens = tens; cell.bg = bg; cell.light = light;
    cell.resetLight = () => { light.visible = false; light.clearShapeModifiers(); light.setScale(1); };
    // MakeQuestion(): 每个格子第一次出 1..25, 第二次出 25..50, 已被用掉的数字重抽
    cell.makeQuestion = () => {
      cell.resetLight();
      let v = 51;
      for (let tries = 0; tries < 10000; tries++) {
        if (cell.makeCount === 0) v = rnd(25) + 1;
        else if (cell.makeCount === 1) v = 25 + rnd(1000000) % 26;
        else { v = 51; break; }
        if (!game.used[v - 1]) break;
      }
      if (v !== 51) game.used[v - 1] = true;
      cell.answer = v;
      if (v < 10) {
        units.setTile(v); units.visible = true; tens.visible = false;
        units.setPosition(f - 13, f2 - 17);
        units.setScaleCenter(11, 20); units.setRotationCenter(11, 20);
      } else if (v < 51) {
        units.setTile(v % 10); tens.setTile(Math.floor(v / 10));
        units.visible = true; tens.visible = true;
        units.setPosition(f - 3, f2 - 17); units.setScaleCenter(1, 20); units.setRotationCenter(1, 20);
        tens.setPosition(f - 24, f2 - 17); tens.setScaleCenter(22, 20); tens.setRotationCenter(22, 20);
      } else {
        units.visible = false; tens.visible = false;
      }
      cell.makeCount++;
    };
    // Light(): 2s 没进展时的提示, 呼吸循环
    cell.light = () => {
      light.visible = true; light.alpha = 0; light.clearShapeModifiers(); light.setScale(1);
      light.addShapeModifier(new LoopMod(new SequenceMod([
        new ParallelMod([new AlphaMod(0.5, 0, 1), new ScaleMod(0.5, 1, 1.05)]),
        new ParallelMod([new AlphaMod(0.5, 1, 0), new ScaleMod(0.5, 1.05, 1)])
      ])));
    };
    // Miss(): 点错时底框和数字左右抖动
    cell.miss = () => {
      const seq = () => new SequenceMod([new RotationMod(0.07, 0, 6), new RotationMod(0.07, 6, -6), new RotationMod(0.07, -6, 6), new RotationMod(0.07, 6, -6), new RotationMod(0.07, -6, 0)]);
      bg.clearShapeModifiers(); bg.addShapeModifier(seq());
      units.clearShapeModifiers(); units.addShapeModifier(seq());
      tens.clearShapeModifiers(); tens.addShapeModifier(seq());
    };
    // ReMake(): 旧数字淡出放大 → 消失 → 第 5 步开始时出新数字并从 0 放大
    cell.reMake = () => {
      cell.block = true;
      cell.resetLight();
      const seq = (onFinish, onSub) => new SequenceMod([
        new ParallelMod([new AlphaMod(0.4, 1, 0), new ScaleMod(0.3, 1, 1.3)]),
        new DelayMod(0.1),
        new ScaleMod(0.001, 1.3, 0),
        new AlphaMod(0.001, 0, 1),
        new ScaleMod(0.15, 0, 1)
      ], onFinish, onSub);
      bg.clearShapeModifiers(); bg.addShapeModifier(seq(() => { cell.block = false; }, (i) => { if (i === 4) cell.makeQuestion(); }));
      units.clearShapeModifiers(); units.addShapeModifier(seq());
      tens.clearShapeModifiers(); tens.addShapeModifier(seq());
    };
    cell.reset = () => {
      cell.block = false; cell.makeCount = 0;
      for (const s of [bg, units, tens]) { s.clearShapeModifiers(); s.alpha = 1; s.setScale(1); s.rot = 0; }
      cell.makeQuestion();
    };
    return cell;
  }

  // ================================================================ 场景:主菜单
  let menuSc = null, gameSc = null;

  function buildMenu() {
    const sc = newScene("menu");
    const base = sc.layer(), top = sc.layer();
    const start = labelButton(base, sc, "btn-start", 80, 230, 160, 40, "开始游戏", () => go.game());
    const high = labelButton(base, sc, "btn-high", 80, 334, 160, 40, "排行榜", () => go.rank());
    const settings = labelButton(base, sc, "btn-settings", 80, 282, 160, 40, "设置", () => settingsDialog.showModal());
    // LED 标题: 6 帧循环动画
    const title = tiled(50, 110, 219, 81, "title", TITLE_DUR.map((_, f) => (g, env) => paintTitle(g, env, f)), 6);
    top.add(title);
    let tf = 0, tacc = 0;
    sc.updaters.push((dt) => {
      tacc += dt;
      let changed = false;
      while (tacc >= TITLE_DUR[tf]) { tacc -= TITLE_DUR[tf]; tf = (tf + 1) % 6; changed = true; }
      if (changed) { title.setTile(tf); app.dirty = true; }
    });
    finishScene(sc);
    // 构造函数里的入场动画: Delay 0.3/0.4/0.5/0.6/0.7 后各用 0.3s 从右侧滑入
    sc.intro = () => {
      const fly = (a, delay, fx, fy, tx, ty) => {
        a.n.setPosition(fx, fy); a.n.clearShapeModifiers();
        a.n.addShapeModifier(new SequenceMod([new DelayMod(delay), new MoveMod(0.3, fx, tx, fy, ty)]));
      };
      fly(start, 0.3, 366, 230, 80, 230);
      fly(settings, 0.4, 326, 282, 80, 282);
      fly(high, 0.6, 335, 334, 80, 334);
    };
    return sc;
  }

  // ================================================================ 场景:游戏
  function buildGame() {
    const sc = newScene("game");
    const L0 = sc.layer(), L1 = sc.layer(), L2 = sc.layer();
    L0.add(sprite(0, 0, W, GAME_HEADER_HEIGHT, "game-header", paintGameHeader));
    L0.add(sprite(5, 66, 48, 24, "lbl-next", (g, env) => paintSmallLabel(g, env, 48, 24, "目标", 34), 6));
    L0.add(sprite(234, 66, 80, 24, "lbl-time", (g, env) => paintSmallLabel(g, env, 80, 24, "用时", 36), 6));
    const dim = screenShade();
    dim.alpha = 0.5;
    dim.visible = false;
    const ready = [
      sprite(128, 198, 70, 100, "ready-1", (g, env) => paintReady(g, env, "1", 70, 100), 14),
      sprite(126, 202, 70, 96, "ready-2", (g, env) => paintReady(g, env, "2", 70, 96), 14),
      sprite(129, 203, 70, 96, "ready-3", (g, env) => paintReady(g, env, "3", 70, 96), 14)
    ];
    const goSpr = sprite(111, 204, 103, 91, "go", paintGo, 16);
    const over = sprite(68, 194, 179, 111, "over", paintGameOver, 16);
    ready.forEach((s) => { s.visible = false; });
    goSpr.visible = false; over.visible = false;
    const board = L0.add(new Node(0, 0, null));
    const cells = [];
    for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) cells.push(makeCell(board, 38 + 61 * c, 180 + 61 * r));
    sc.layout = (extraHeight) => {
      board.setPosition(0, extraHeight * 0.55);
      L2.setPosition(0, extraHeight * 0.55);
    };
    const timer = makeTimer(L0, 184, 91);
    const targetDisplay = L0.add(new Node(66, 42, (g) => {
      g.fillStyle = "#baf6e8";
      g.font = "bold 29px " + SANS;
      g.textAlign = "left";
      g.textBaseline = "middle";
      g.fillText(String(G.next), 0, 21);
    }));
    targetDisplay.setPosition(14, 90);
    const countdownClock = L2.add(new Node(0, 0, null));
    L1.add(dim);
    ready.forEach((s) => L2.add(s));
    L2.add(goSpr); L2.add(over);
    finishScene(sc);

    const G = game = { time: 0, playing: false, next: 1, used: new Array(50).fill(false), cells, helpTime: 0, helpUsed: false, phase: "idle" };
    sc.stop = () => {
      G.playing = false;
      countdownClock.clearShapeModifiers();
      over.clearShapeModifiers();
    };
    // InitData(): 每局开始时的复位
    sc.initData = () => {
      countdownClock.clearShapeModifiers();
      targetDisplay.visible = false;
      for (const s of ready) { s.visible = false; s.clearShapeModifiers(); s.alpha = 1; }
      goSpr.visible = false; goSpr.clearShapeModifiers(); goSpr.alpha = 1; goSpr.setPosition(111, 204);
      over.visible = false; over.clearShapeModifiers(); over.alpha = 1;
      dim.visible = true;
      G.time = 0; G.next = 1; G.used = new Array(50).fill(false); G.playing = false;
      G.helpTime = 0; G.helpUsed = false; G.phase = "idle";
      timer.setTimer(0);
      for (const c of cells) c.reset();
      app.dirty = true;
    };

    // Ready(): 3-2-1-go 倒计时, 每次进入游戏场景都会走一遍
    const start = () => { targetDisplay.visible = true; dim.visible = false; G.playing = true; G.phase = "play"; app.dirty = true; };
    const show = (s) => {
      for (const digit of ready) digit.visible = false;
      s.clearShapeModifiers();
      s.alpha = 0;
      s.visible = true;
      s.addShapeModifier(new AlphaMod(0.4, 0, 1));
      playSound("count");
    };
    const drawStart = () => {
      playSound("go");
      ready[0].visible = false;
      goSpr.clearShapeModifiers(); goSpr.alpha = 0; goSpr.visible = true;
      goSpr.addShapeModifier(new AlphaMod(0.2, 0, 1));
      goSpr.setPosition(111, 204);
      goSpr.addShapeModifier(new SequenceMod([new DelayMod(0.9), new MoveMod(0.25, 111, -209, 204, 204)]));
    };
    sc.ready = () => {
      G.phase = "ready";
      countdownClock.clearShapeModifiers();
      countdownClock.addShapeModifier(new SequenceMod([new DelayMod(1), new DelayMod(1), new DelayMod(1), new DelayMod(1), new DelayMod(1)], start, (i) => {
        if (i === 1) show(ready[2]);
        else if (i === 2) show(ready[1]);
        else if (i === 3) show(ready[0]);
        else if (i === 4) drawStart();
      }));
      app.dirty = true;
    };
    sc.enterFinish = sc.ready;

    const gameOver = (won) => {
      playSound(won ? "finish" : "miss");
      G.playing = false;
      G.phase = "over";
      dim.visible = true;
      if (won) {
        G.time = centiseconds(G.time) / 100;
        timer.setTimer(G.time);
        const isRecord = app.best === null || centiseconds(G.time) < centiseconds(app.best);
        if (isRecord) {
          app.best = G.time;
          localStorage.setItem("1to50.best", String(app.best));
        }
        openLeaderboard({
          title: isRecord ? "新纪录！" : "通关完成",
          time: G.time,
          isRecord,
          roundId: crypto.randomUUID(),
        });
        return;
      }
      over.clearShapeModifiers();
      over.alpha = 0;
      over.visible = true;
      over.addShapeModifier(new AlphaMod(0.2, 0, 1));
      over.addShapeModifier(new SequenceMod([new DelayMod(3)], () => go.menu()));
    };

    const answerCell = (cell) => {
      cell.reMake();
      if (G.next < 50) playSound("correct");
      G.helpTime = G.time;
      G.helpUsed = false;
      if (G.next === 50) {
        targetDisplay.visible = false;
        gameOver(true);
      } else {
        G.next++;
      }
      app.dirty = true;
    };
    const helpOn = () => {
      const cell = cells.find((c) => c.answer === G.next && !c.block);
      if (cell) cell.light();
    };
    // onSceneTouchEvent(ACTION_DOWN)
    sc.onDown = (x, y) => {
      const boardY = y - board.y;
      if (!G.playing) return;
      for (const cell of cells) {
        if (cell.block || x < cell.x0 || x > cell.x0 + 60 || boardY < cell.y0 || boardY > cell.y0 + 60) continue;
        if (G.next === cell.answer) answerCell(cell);
        else {
          cell.miss();
          playSound("miss");
          if (app.vibration) navigator.vibrate?.(80);
        }
        return;
      }
    };
    // 计时使用前台经过的时间，动画帧的限幅不影响成绩。
    sc.updaters.push((dt) => {
      if (!G.playing) return;
      G.time = Math.min(300, G.time + dt);
      timer.setTimer(G.time);
      if (G.time === 300) { gameOver(false); return; }
      if (!G.helpUsed && G.time - G.helpTime >= 2) { helpOn(); G.helpUsed = true; }
      app.dirty = true;
    });
    return sc;
  }

  // ================================================================ 导演:定时器 / 转场 / 主循环
  const app = { scene: null, now: 0, timers: [], busy: false, dirty: true, best: Number(localStorage.getItem("1to50.best")) || null, sound: localStorage.getItem("1to50.sound") !== "0", vibration: localStorage.getItem("1to50.vibration") !== "0" };

  // after(秒, 回调, 所属场景): 带所属场景的定时器只在该场景是当前场景且不在转场中时触发
  function after(sec, fn, owner) {
    app.timers.push({ at: app.now + sec, fn, owner: owner || null });
  }
  function step(dt, elapsed = dt) {
    const playingAtFrameStart = app.scene === gameSc && game?.playing;
    app.now += dt;
    if (app.timers.length) {
      const list = app.timers;
      app.timers = [];
      for (const t of list) {
        if (app.now < t.at || (t.owner && t.owner === app.scene && app.busy)) { app.timers.push(t); continue; }
        if (t.owner && t.owner !== app.scene) continue;
        t.fn();
        app.dirty = true;
      }
    }
    if (!app.scene) return;
    app.scene.root.update(dt);
    for (const u of app.scene.updaters) u(app.scene === gameSc ? (playingAtFrameStart ? elapsed : 0) : dt);
  }
  // ChangeScene(from, to): 0.5s 淡入黑场 → 换场景 → 0.5s 淡出 → onEnterTransitionDidFinish
  function changeScene(to, prep) {
    if (app.busy) return false;
    const from = app.scene;
    if (prep) prep();
    if (!from) {
      app.scene = to;
      to.black.visible = false;
      app.dirty = true;
      to.enterFinish();
      return true;
    }
    app.busy = true;
    from.black.visible = true; from.black.alpha = 0;
    from.black.clearShapeModifiers();
    from.black.addShapeModifier(new AlphaMod(0.5, 0, 1));
    app.dirty = true;
    after(0.5, () => {
      from.black.visible = false;
      app.scene = to;
      to.black.visible = true; to.black.alpha = 1;
      to.black.clearShapeModifiers();
      to.black.addShapeModifier(new AlphaMod(0.5, 1, 0));
      after(0.5, () => { to.black.visible = false; app.busy = false; to.enterFinish(); app.dirty = true; });
    });
    return true;
  }
  const go = {
    menu() {
      if (app.scene === gameSc && !app.busy) gameSc.stop();
      changeScene(menuSc);
    },
    game() { changeScene(gameSc, () => gameSc.initData()); },
    restart() {
      if (app.scene !== gameSc || app.busy) return;
      gameSc.initData();
      gameSc.ready();
    },
    rank() { openLeaderboard(); }
  };

  for (const [id, action] of [["u50t-back", go.menu], ["u50t-restart", go.restart]]) {
    document.getElementById(id).addEventListener("click", () => {
      unlockAudio();
      playSound("tap");
      action();
    });
  }

  // ================================================================ 渲染
  function hasActive(n) {
    if (!n.visible) return false;
    if (n.mods.length) return true;
    for (const c of n.children) if (hasActive(c)) return true;
    return false;
  }
  function render() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    if (!app.scene) return;
    const showActions = app.scene === gameSc && !app.busy;
    if (gameActions.hidden === showActions) gameActions.hidden = !showActions;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(raster("screen-bg", W, H, 0, paintBackground), 0, 0, canvas.width, canvas.height);
    ctx.setTransform(S, 0, 0, S, viewport.x, sceneTop(app.scene));
    app.scene.root.draw(ctx);
    app.dirty = false;
  }
  // ================================================================ 输入
  function toStage(e) {
    const r = canvas.getBoundingClientRect();
    const x = (e.clientX - r.left) * canvas.width / r.width;
    const y = (e.clientY - r.top) * canvas.height / r.height;
    return { x: (x - viewport.x) / S, y: (y - sceneTop(app.scene)) / S };
  }
  let pressed = null;
  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (app.busy || rankDialog.open || settingsDialog.open || !app.scene) return;
    const p = toStage(e), sc = app.scene;
    for (let i = sc.areas.length - 1; i >= 0; i--) {
      const a = sc.areas[i];
      if (p.x >= a.n.x && p.x <= a.n.x + a.n.w && p.y >= a.n.y && p.y <= a.n.y + a.n.h) {
        a.press(); pressed = a; app.dirty = true;
        return;
      }
    }
    if (sc.onDown) { sc.onDown(p.x, p.y); app.dirty = true; }
  });
  window.addEventListener("pointerup", () => {
    unlockAudio();
    if (!pressed) return;
    const a = pressed;
    pressed = null;
    a.release();
    app.dirty = true;
    if (a.onTap) {
      playSound("tap");
      a.onTap();
    }
  });
  window.addEventListener("pointercancel", () => {
    if (!pressed) return;
    pressed.release(); pressed = null; app.dirty = true;
  });

  // ---- 排行榜与本局成绩 ----
  const rankDialog = document.getElementById("u50t-rank");
  const rankStatus = document.getElementById("u50t-rank-status");
  const rankToday = document.getElementById("u50t-rank-today");
  const rankList = document.getElementById("u50t-rank-list");
  const rankScroll = rankDialog.querySelector(".u50t-rank-scroll");
  const resultPanel = document.getElementById("u50t-result");
  const resultTitle = document.getElementById("u50t-result-title");
  const resultTime = document.getElementById("u50t-result-time");
  const scoreStatus = document.getElementById("u50t-score-status");
  const editName = document.getElementById("u50t-edit-name");
  const namePrompt = document.getElementById("u50t-name-prompt");
  const nameForm = document.getElementById("u50t-name-form");
  const playerName = document.getElementById("u50t-player-name");
  const saveName = document.getElementById("u50t-save-name");
  const nameStatus = document.getElementById("u50t-name-status");
  const rankFilters = rankDialog.querySelectorAll("[data-period]");
  const dateFormat = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  });
  let rankRequest;
  let rankPeriod = "all";
  let result = null;

  async function loadLeaderboard(period, keepPosition = false) {
    rankPeriod = period;
    rankRequest?.abort();
    const request = new AbortController();
    rankRequest = request;
    for (const button of rankFilters) {
      button.setAttribute("aria-pressed", String(button.dataset.period === period));
    }
    if (!keepPosition) {
      rankToday.hidden = true;
      rankList.replaceChildren();
      rankScroll.scrollTop = 0;
      rankStatus.hidden = false;
      rankStatus.textContent = "加载中…";
    }
    const name = currentNickname();
    const mine = period === "today";
    let personalFetchFailed = false;
    try {
      let data = { entries: [] };
      if (!mine || name) {
        const url = mine ? "/api/scores/by-name?period=today&name=" + encodeURIComponent(name) : "/api/leaderboard";
        try {
          if (!navigator.onLine) throw new Error("Offline");
          const response = await fetch(url, { signal: request.signal });
          if (!response.ok) throw new Error("Scores unavailable");
          data = await response.json();
          if (!data.ok || !Array.isArray(data.entries)) throw new Error("Invalid scores");
        } catch (error) {
          if (!mine) throw error;
          data = { entries: [] };
          personalFetchFailed = true;
        }
      }
      if (request.signal.aborted) return;
      if (mine) {
        const remoteIds = new Set(data.entries.map((entry) => entry.recordId));
        const today = beijingDay(new Date());
        const local = readHistory().filter((entry) =>
          beijingDay(comparableDate(entry.recordedAt)) === today && !remoteIds.has(entry.recordId)
        );
        data.entries = [...data.entries, ...local]
          .sort((a, b) => comparableDate(b.recordedAt) - comparableDate(a.recordedAt));
      }
      const scrollTop = rankScroll.scrollTop;
      rankList.replaceChildren();
      if (data.today) {
        const seconds = Math.round(data.today.totalSeconds);
        const duration = Math.floor(seconds / 3600) + " 小时 " + Math.floor(seconds / 60) % 60 + " 分 " + seconds % 60 + " 秒";
        rankToday.textContent = `今日已上榜 ${data.today.rounds} 局 · 累计 ${duration}`;
        rankToday.hidden = false;
      }
      rankToday.hidden = !data.today;
      rankStatus.hidden = !mine && data.entries.length > 0;
      rankStatus.textContent = mine
        ? (!name ? "输入昵称即可查询今天的成绩" : personalFetchFailed ? "暂时无法查询，显示今天的本机记录" : "今天「" + name + "」的成绩与本机记录（北京时间）")
        : "暂无成绩";
      if (mine && name && !data.entries.length && !personalFetchFailed) rankStatus.textContent = "今天暂无个人成绩";
      if (mine && !name) showNamePrompt();
      for (const entry of data.entries) {
        const row = document.createElement("li");
        if (result?.recordId === entry.recordId) row.classList.add("u50t-rank-own");
        const body = document.createElement("div");
        const player = document.createElement("div");
        const date = document.createElement("time");
        const score = document.createElement("strong");
        body.className = "u50t-rank-entry";
        const name = document.createElement("span");
        name.textContent = entry.playerName;
        if (entry.localOnly) name.textContent += " · 未上传";
        const parsed = comparableDate(entry.recordedAt);
        if (Number.isFinite(parsed.valueOf())) {
          date.dateTime = parsed.toISOString();
          date.textContent = dateFormat.format(parsed);
        }
        score.textContent = Number(entry.timeSeconds).toFixed(2) + " s";
        player.append(name, date);
        body.append(player, score);
        row.append(body);
        rankList.append(row);
      }
      if (keepPosition) rankScroll.scrollTop = scrollTop;
    } catch {
      if (!request.signal.aborted) {
        rankStatus.hidden = false;
        rankStatus.textContent = "排行榜加载失败，请稍后重试";
      }
    }
  }

  for (const button of rankFilters) {
    button.addEventListener("click", () => loadLeaderboard(button.dataset.period));
  }
  function currentNickname() {
    return localStorage.getItem("1to50.name")?.trim() || "";
  }

  function comparableDate(value) {
    const raw = String(value ?? "");
    return new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? raw.replace(" ", "T") + "Z" : raw);
  }

  function beijingDay(date) {
    if (!Number.isFinite(date.valueOf())) return "";
    return new Date(date.valueOf() + 8 * 3600_000).toISOString().slice(0, 10);
  }

  function readHistory() {
    try {
      const history = JSON.parse(localStorage.getItem("1to50.history") || "[]");
      return Array.isArray(history) ? history : [];
    } catch {
      return [];
    }
  }

  function rememberRound(round, name, pending = round.recordId == null) {
    const history = readHistory().filter((entry) => entry.roundId !== round.roundId);
    history.unshift({
      roundId: round.roundId, recordId: round.recordId, playerName: name || "本机成绩",
      timeSeconds: round.time, recordedAt: round.recordedAt, localOnly: pending,
      pendingName: pending ? name : undefined,
    });
    // Keep pending rounds even when there are more than 200 completed records.
    let confirmed = 0;
    localStorage.setItem("1to50.history", JSON.stringify(history.filter((entry) =>
      entry.localOnly || ++confirmed <= 200
    )));
  }

  function showNamePrompt() {
    if (nameForm.parentElement !== namePrompt) namePrompt.append(nameForm);
    if (nameForm.hidden) {
      playerName.value = "";
      nameStatus.textContent = "";
      nameForm.hidden = false;
    }
    editName.setAttribute("aria-expanded", "true");
  }

  const uploadingRounds = new Set();
  let retryTimer;
  let syncing = false;

  function scheduleSync() {
    clearTimeout(retryTimer);
    if (navigator.onLine) retryTimer = setTimeout(syncPendingRounds, 30000);
  }

  async function uploadRound(round, name) {
    if (uploadingRounds.has(round.roundId)) return false;
    rememberRound(round, name, true);
    if (!navigator.onLine) {
      if (result === round) scoreStatus.textContent = "已保存在本机，联网后同步";
      return false;
    }
    uploadingRounds.add(round.roundId);
    if (result === round) {
      saveName.disabled = true;
      scoreStatus.textContent = "成绩提交中…";
    }
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 10000);
    try {
      let clientId = localStorage.getItem("1to50.clientId");
      if (!clientId) {
        clientId = crypto.randomUUID();
        localStorage.setItem("1to50.clientId", clientId);
      }
      const response = await fetch("/api/score", {
        method: "POST",
        signal: request.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId, roundId: round.roundId, playerName: name, timeSeconds: round.time,
          completedAt: round.recordedAt,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error("Score submission failed");
      round.recordId = data.recordId;
      rememberRound(round, name);
      if (result === round) scoreStatus.textContent = `${name} · 世界排名 #${data.rank}`;
      return true;
    } catch {
      if (result === round) scoreStatus.textContent = "已保存在本机，稍后自动同步";
      scheduleSync();
      return false;
    } finally {
      clearTimeout(timeout);
      uploadingRounds.delete(round.roundId);
      if (result === round) saveName.disabled = false;
    }
  }

  async function syncPendingRounds() {
    const name = currentNickname();
    if (syncing || !name || !navigator.onLine) return;
    clearTimeout(retryTimer);
    syncing = true;
    let changed = false;
    try {
      const pending = readHistory().filter((entry) => entry.localOnly && entry.roundId);
      for (const entry of pending.reverse()) {
        if (uploadingRounds.has(entry.roundId)) continue;
        const round = result?.roundId === entry.roundId ? result : {
          roundId: entry.roundId, recordId: entry.recordId,
          time: entry.timeSeconds, recordedAt: entry.recordedAt,
        };
        if (!(await uploadRound(round, entry.pendingName || name))) break;
        changed = true;
      }
    } finally {
      syncing = false;
      if (changed && rankDialog.open) loadLeaderboard(rankPeriod, true);
    }
  }

  function openLeaderboard(round = null) {
    result = round;
    rankPeriod = navigator.onLine ? "all" : "today";
    resultPanel.hidden = !round;
    if (round) {
      round.recordedAt = new Date().toISOString();
      rememberRound(round, currentNickname());
      resultTitle.textContent = round.title;
      resultTitle.classList.toggle("u50t-record", round.isRecord);
      resultTime.textContent = round.time.toFixed(2) + " s";
    }
    scoreStatus.textContent = "";
    nameStatus.textContent = "";
    rankStatus.textContent = "加载中…";
    rankStatus.hidden = false;
    rankToday.hidden = true;
    rankList.replaceChildren();
    rankScroll.scrollTop = 0;
    rankScroll.append(nameForm);
    nameForm.hidden = true;
    editName.setAttribute("aria-expanded", "false");
    saveName.disabled = false;
    for (const button of rankFilters) button.setAttribute("aria-pressed", String(button.dataset.period === rankPeriod));
    rankDialog.showModal();
    loadLeaderboard(rankPeriod);
    const name = currentNickname();
    if (round && !name) {
      scoreStatus.textContent = "填写昵称后上榜，本局已保存到「今天」";
      showNamePrompt();
    } else if (round) {
      uploadRound(round, name).then((uploaded) => {
        if (uploaded && result === round && rankDialog.open) loadLeaderboard(rankPeriod, true);
      });
    }
  }

  editName.addEventListener("click", () => {
    nameForm.hidden = !nameForm.hidden;
    editName.setAttribute("aria-expanded", String(!nameForm.hidden));
    if (!nameForm.hidden) {
      playerName.value = currentNickname();
      nameStatus.textContent = "";
      playerName.focus();
      playerName.select();
    }
  });

  nameForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const round = result;
    if (round && uploadingRounds.has(round.roundId)) return;
    const name = playerName.value.trim().slice(0, 16);
    if (!name) {
      nameStatus.textContent = "请输入昵称";
      return;
    }
    const wasPrompt = nameForm.parentElement === namePrompt;
    localStorage.setItem("1to50.name", name);
    if (!round) {
      if (wasPrompt) {
        rankScroll.append(nameForm);
        nameForm.hidden = true;
        editName.setAttribute("aria-expanded", "false");
      } else nameStatus.textContent = "昵称已保存";
      if (rankPeriod === "today") loadLeaderboard("today", !wasPrompt);
      syncPendingRounds();
      return;
    }
    nameStatus.textContent = "更新本局成绩…";
    const uploaded = await uploadRound(round, name);
    if (result !== round) return;
    nameStatus.textContent = uploaded ? "本局昵称已更新" : "昵称已保存，联网后同步成绩";
    syncPendingRounds();
    if (uploaded) {
      if (wasPrompt) {
        rankScroll.append(nameForm);
        nameForm.hidden = true;
        editName.setAttribute("aria-expanded", "false");
      }
      loadLeaderboard(rankPeriod, !wasPrompt);
    }
  });

  document.getElementById("u50t-play-again").addEventListener("click", () => {
    result = null;
    rankDialog.close();
    unlockAudio();
    playSound("tap");
    if (app.scene === gameSc) go.restart();
    else go.game();
  });
  rankDialog.addEventListener("close", () => {
    if (rankDialog.open) return;
    rankRequest?.abort();
    if (result) {
      result = null;
      go.menu();
    }
  });

  const settingsDialog = document.getElementById("u50t-settings");
  const soundToggle = document.getElementById("u50t-sound");
  const vibrationToggle = document.getElementById("u50t-vibration");
  soundToggle.checked = app.sound;
  vibrationToggle.checked = app.vibration;
  soundToggle.addEventListener("change", () => {
    app.sound = soundToggle.checked;
    localStorage.setItem("1to50.sound", app.sound ? "1" : "0");
    if (app.sound) {
      unlockAudio();
      playSound("tap");
    }
  });
  vibrationToggle.addEventListener("change", () => {
    app.vibration = vibrationToggle.checked;
    localStorage.setItem("1to50.vibration", app.vibration ? "1" : "0");
  });
  document.getElementById("u50t-switch-classic").addEventListener("click", () => {
    localStorage.setItem(uiPreference, "classic");
  });

  function boot() {
    menuSc = buildMenu();
    gameSc = buildGame();
    resize();
    app.scene = menuSc;
    menuSc.black.visible = false;
    menuSc.enterFinish();
    menuSc.intro();
    render();
  }

  window.addEventListener("resize", resize);
  if (window.ResizeObserver) new ResizeObserver(() => resize()).observe(wrap);

  let last = performance.now();
  window.addEventListener("online", syncPendingRounds);
  document.addEventListener("visibilitychange", () => {
    last = performance.now();
    if (!document.hidden) syncPendingRounds();
  });
  function frame(now) {
    const elapsed = Math.max(0, (now - last) / 1000);
    last = now;
    if (!document.hidden) step(Math.min(0.05, elapsed), elapsed);
    if (app.scene && (app.dirty || hasActive(app.scene.root))) render();
    requestAnimationFrame(frame);
  }

  boot();
  syncPendingRounds();
  requestAnimationFrame(frame);
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("/service-worker.js").catch(() => {});
  }
})();
