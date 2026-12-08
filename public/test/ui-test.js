/* 1to50 — UI 复刻测试页(隔离)
 * 逆向依据: com.westriversw.b1to50 v3.9(AndEngine GLES1, Camera 320×480, RatioResolutionPolicy, 竖屏):
 *  - GameActivity: 启动顺序(启动画面 ≥3s 后直接进菜单)与 ChangeScene 的黑场转场(0.5s 淡入 → 换场景 → 0.5s 淡出)
 *  - MainScene: 三段背景 + 5 个 TiledTextureRegion 按钮(普通/按下两帧) + LED 标题 6 帧动画 + 右上角星标
 *  - GameScene/AnswerNode/QuestionNode/TimeScore/StarNode/StarBox: 25 格棋盘, 问题队列, 七段码计时器, 3-2-1-go 倒计时
 *  - HighScoreScene/RankLocalLayer/RankWorldLayer/RankDataNode: 排行榜(入场静态摆放, 切标签才滑入)
 * 本页复刻的是布局坐标, 动画时序与观感:全部美术用 Canvas 程序化重绘, 不包含 APK 的任何图片/音频资源。
 * 隔离约束:不注册 Service Worker, 不读写 localStorage, 不请求任何网络接口;样式限定在 .u50t 命名空间内。
 * 近似部分(推测):原版位图字用同字高的系统字体代替, LED 字形与各发光体的模糊半径为估计值, 系统对话框用替身。
 */
"use strict";
(() => {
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
  const statusEl = document.getElementById("u50t-status");
  let S = 1;                       // 设备像素 / 逻辑像素
  let rasters = new Map();

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const rect = wrap.getBoundingClientRect();
    const k = Math.min(rect.width / W, rect.height / H) * dpr;
    const next = k >= 1 ? Math.floor(k * 2) / 2 : Math.max(0.25, k);   // 半像素步进, 逻辑坐标尽量落在整点上
    if (next === S && canvas.width === Math.round(W * S)) return;
    S = next;
    canvas.width = Math.max(1, Math.round(W * S));
    canvas.height = Math.max(1, Math.round(H * S));
    canvas.style.width = (canvas.width / dpr) + "px";
    canvas.style.height = (canvas.height / dpr) + "px";
    rasters = new Map();
    app.dirty = true;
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
  function rect(x, y, w, h, color) {
    const n = new Node(w, h, (g) => { g.fillStyle = color; g.fillRect(0, 0, w, h); });
    n.setPosition(x, y);
    return n;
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
  // 背景: 底色渐变 + 6px 棋盘格颗粒 + 右侧透镜状亮区 + 顶栏; game=true 时顶栏是整宽 LED 面板
  function paintBackground(g, env, game) {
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
    if (!game) {
      const sg = g.createLinearGradient(0, 0, 0, 52);
      sg.addColorStop(0, "#102429");
      sg.addColorStop(1, "#1A3B3C");
      g.fillStyle = sg;
      g.fillRect(0, 0, W, 52);
      g.fillStyle = "rgba(200,245,245,0.35)";
      g.fillRect(0, 51, W, 1);
      return;
    }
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
  // 每块标签贴图的版式(图标中心 / 文字起点 / 基线 / 大写高度 / 文字宽 / 按下时文字右移)都按图集逐像素量得
  const LABEL_POS = {
    "START": { icon: 5.5, tx: 17, base: 23, cap: 15, tw: 70, dx: 2 },
    "SOUND": { icon: 35.5, tx: 44, base: 27, cap: 16, tw: 79, dx: 4 },
    "NO SOUND": { icon: 9.5, tx: 18, base: 27, cap: 16, tw: 119, dx: 3 },
    "FACEBOOK": { icon: 10.5, tx: 19, base: 26, cap: 15, tw: 119, dx: 4 },
    "HIGH SCORES": { icon: 10.5, tx: 21, base: 25, cap: 15, tw: 155, dx: 2 },
    "MORE APPS": { icon: 9.5, tx: 21, base: 21, cap: 16, tw: 131, dx: 2 }
  };
  const LABEL = {
    normal: { body: "rgba(198,208,209,0.97)", edge: "rgba(232,240,241,0.9)", line: "rgba(156,189,236,0.7)", glow: "#73A5FD", wide: "#6DA1FF", r: 2, a: 0.8, wr: 5, wa: 0.45 },
    pressed: { body: "#D6D9E2", edge: "rgba(255,255,255,0.9)", line: "rgba(166,229,245,0.7)", glow: "#6DE2FF", r: 9, a: 0.8 },
    purple: { body: "rgba(208,220,216,0.97)", edge: "rgba(236,232,246,0.9)", line: "rgba(165,81,237,0.7)", glow: "#8604FF", r: 7, a: 0.8 },
    purpleHi: { body: "#D6D9E2", edge: "rgba(255,255,255,0.9)", line: "rgba(190,140,250,0.7)", glow: "#8604FF", r: 7, a: 0.8 }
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
    const p = LABEL_POS[text] || { icon: 9.5, tx: 21, base: th / 2 + 7, cap: 15, tw: tw - 34, dx: 0 };
    const pressed = st === LABEL.pressed || st === LABEL.purpleHi;
    const t = sysText((p.cap >= 16 ? 22 : 21) + "px " + SANS, text, p.tw, p.tw);
    const x0 = p.tx + (pressed ? p.dx : 0);
    const face = pen(t, x0, p.base, false), ink = pen(t, x0, p.base, true);
    labelIcon(g, env, p.icon, p.base - 8);
    if (st.wide) env.glow(st.wr, st.wide, st.wa, face);
    env.glow(st.r, st.glow, st.a, face);
    // 字外 1px 亮边 + 1px 蓝描边
    g.lineJoin = "round";
    g.lineWidth = 5; g.strokeStyle = st.line; ink(g);
    g.lineWidth = 3; g.strokeStyle = st.edge; ink(g);
    g.fillStyle = st.body;
    face(g);
  }
  // 游戏界面的 "Next" / "Time Score" 小标签: 白字 + 青色光晕, 在贴图内水平居中
  function paintSmallLabel(g, env, tw, th, text, target) {
    const t = sysText("15px " + SANS, text, target, target);
    const face = pen(t, (tw - t.w) / 2, 18, false);
    env.glow(5, "#6DE2FF", 0.5, face);
    g.fillStyle = "#F4FAFA";
    face(g);
  }

  function starPath(g, cx, cy, rOut, rIn) {
    g.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? rIn : rOut;
      const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.closePath();
  }
  function paintStar(g, env, gold) {
    const draw = (tg, grow) => { starPath(tg, 13, 13.6, 12.2 + grow, 6.3 + grow); };
    env.glow(2.5, "#FFFFBE", 0.95, (tg) => { draw(tg, 0.8); tg.fill(); });
    draw(g, 0);
    const grd = g.createLinearGradient(0, 2, 0, 20);
    if (gold) {
      grd.addColorStop(0, "#FFF37F"); grd.addColorStop(0.25, "#ECD467"); grd.addColorStop(0.6, "#D4BE6A"); grd.addColorStop(0.85, "#B8A774"); grd.addColorStop(1, "#A99A7C");
    } else {
      grd.addColorStop(0, "#EFF8FD"); grd.addColorStop(0.25, "#DFEDF7"); grd.addColorStop(0.6, "#C5D1DB"); grd.addColorStop(0.85, "#B1BDC4"); grd.addColorStop(1, "#A9B8BB");
    }
    g.fillStyle = grd; g.fill();
  }
  const paintStarGold = (g, env) => paintStar(g, env, true);
  const paintStarSilver = (g, env) => paintStar(g, env, false);
  // 星数: >65s 0 颗, >60s 1 颗 … >20s 9 颗, ≤20s 10 颗(阈值是"大于", 所以用 ceil)
  function starCount(t) {
    if (t > 65) return 0;
    if (t > 20) return 10 - Math.ceil((t - 20) / 5);
    return 10;
  }
  // StarNode: ≤5 颗银星, >5 颗金星; right 右对齐(菜单) / center 居中(星框) / compact 排行榜(0.45 缩放, 间距 9)
  function makeStars(parent, fx, fy, mode, scx, scy) {
    const node = new Node(0, 0, null);
    parent.add(node);
    const sprites = [];
    for (let i = 0; i < 10; i++) {
      const s = sprite(fx, fy, 26, 26, i >= 5 ? "star-gold" : "star-silver", i >= 5 ? paintStarGold : paintStarSilver, 6);
      if (mode === "compact") s.setScale(0.45);
      s.visible = false;
      node.add(s);
      sprites.push(s);
    }
    const star = { node, sprites, count: 0 };
    star.setTime = (t, animate) => {
      for (const s of sprites) s.visible = false;
      star.count = starCount(t);
      if (star.count <= 0) return;
      let list = sprites.slice(0, 5), n = star.count;
      if (n > 5) { list = sprites.slice(5); n -= 5; }
      for (let i = 0; i < n; i++) {
        const s = list[i];
        let x = fx;
        if (mode === "right") x = fx - i * 22;
        else if (mode === "center") x = fx + (5 - n) * 11 + i * 22;
        else x = fx + i * 9;
        s.setPosition(x, fy);
        if (animate) {
          s.setScaleCenter(scx - x, scy - fy);
          s.setScale(0);
          s.clearShapeModifiers();
          s.addShapeModifier(new SequenceMod([new ScaleMod(0.2, 0, 1.2), new ScaleMod(0.05, 1.2, 1)]));
        }
        s.visible = true;
      }
    };
    star.setTime(100, false);
    return star;
  }

  // ---- 数字 ----
  // 格子里的白字 26×31 / 队列里的灰色大数字 41×51: 圆头粗体数字, 居中, 1px 薄荷绿描边 + 薄荷绿光晕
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
  // 七段码 32×50: 3px 细线段, 亮段珊瑚色 + 红色光晕, 未亮段深灰(排行榜里整只计时器按 0.26 缩放使用)
  const SEG_MAP = ["abcdef", "bc", "abged", "abgcd", "fgbc", "afgcd", "afgedc", "abc", "abcdefg", "abcdfg"];
  const SEG_LINE = { a: [3, 5, 28, 5], g: [3, 25, 28, 25], d: [3, 47, 28, 47], f: [6.5, 8.5, 6.5, 21.5], b: [24.5, 8.5, 24.5, 21.5], e: [6.5, 28.5, 6.5, 41.5], c: [24.5, 28.5, 24.5, 41.5] };
  function segs(gg, keys) {
    for (const k of keys) {
      const s = SEG_LINE[k];
      gg.beginPath(); gg.moveTo(s[0], s[1]); gg.lineTo(s[2], s[3]); gg.stroke();
    }
  }
  function paintSeg(g, env, d) {
    const on = SEG_MAP[d], off = "abcdefg".split("").filter((k) => !on.includes(k)).join("");
    g.lineCap = "butt"; g.lineWidth = 3;
    env.glow(5, "#FF6767", 0.6, (tg) => { tg.lineWidth = 3; tg.lineCap = "butt"; segs(tg, on); });
    if (off) {
      env.glow(4, "#FF6767", 0.25, (tg) => { tg.lineWidth = 3; tg.lineCap = "butt"; segs(tg, off); });
      g.strokeStyle = "rgba(74,74,74,0.55)"; segs(g, off);
    }
    g.strokeStyle = "#DAB1AD"; segs(g, on);
  }
  // 计时器的小数点: 14×14 贴图正中一个 5×5 的珊瑚色方块 + 红色光晕
  function paintCoralDot(g, env) {
    env.glow(4, "#FF6767", 0.7, (tg) => tg.fillRect(4.5, 4.5, 5, 5));
    g.fillStyle = "#DBB0AC";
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
  // 问题队列里代表"还没轮到"的灰色圆角小方框 22×23
  function paintQueueDot(g, env) {
    const p = (gg) => rr(gg, 5, 5.5, 12, 12, 3);
    env.glow(3, "#3DFFE6", 0.5, (tg) => { p(tg); tg.fill(); });
    p(g); g.fillStyle = "rgba(195,195,195,0.6)"; g.fill();
    g.lineWidth = 1; g.strokeStyle = "rgba(230,216,218,0.6)"; g.stroke();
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
  // 星框面板 216×129: 半透明深灰圆角面板 + 青灰色标题带 + 两行白字
  function paintStarPanel(g, env) {
    rr(g, 0.5, 0.5, 215, 128, 4);
    const pg = g.createLinearGradient(0, 0, 0, 129);
    pg.addColorStop(0, "rgba(77,77,77,0.60)"); pg.addColorStop(1, "rgba(98,107,110,0.65)");
    g.fillStyle = pg; g.fill();
    g.save();
    rr(g, 0.5, 0.5, 215, 128, 4); g.clip();
    g.fillStyle = "rgba(113,145,156,0.84)"; g.fillRect(0, 12, 216, 14);
    const lg = g.createLinearGradient(0, 25, 0, 35);
    lg.addColorStop(0, "rgba(246,251,252,0.95)"); lg.addColorStop(1, "rgba(246,251,252,0)");
    g.fillStyle = lg; g.fillRect(0, 25, 216, 10);
    g.restore();
    const t1 = sysText("bold 15px " + SANS, "CONGRATULATION!", 151, 151), t2 = sysText("14px " + SANS, "YOU WON A NEW STAR", 155, 155);
    env.glow(3, "#DFF6FF", 0.5, (tg) => { pen(t1, 107 - t1.w / 2, 26.5, false)(tg); pen(t2, 107 - t2.w / 2, 66.5, false)(tg); });
    g.fillStyle = "rgba(255,255,255,0.92)";
    pen(t1, 107 - t1.w / 2, 26.5, false)(g);
    pen(t2, 107 - t2.w / 2, 66.5, false)(g);
  }

  // ---- 排行榜 ----
  // 标题横幅 160×16: 两条向上拱的弧围成的月牙形, 奶黄色小写字
  function paintRankTitle(g, env, text) {
    const shape = (gg) => { gg.beginPath(); gg.moveTo(0, 15.5); gg.ellipse(80, 15.5, 80, 15, 0, Math.PI, 0); gg.quadraticCurveTo(80, 9.5, 0, 15.5); gg.closePath(); };
    const lg = g.createLinearGradient(0, 1, 0, 15);
    lg.addColorStop(0, "rgba(132,205,246,0.75)"); lg.addColorStop(0.45, "rgba(100,165,220,0.6)"); lg.addColorStop(1, "rgba(62,147,221,0.40)");
    shape(g); g.fillStyle = lg; g.fill();
    g.lineWidth = 1; g.strokeStyle = "rgba(210,236,255,0.6)"; g.stroke();
    const tw = { global: 36, country: 48, local: 28, daily: 28 }[text] || 40;
    const t = sysText("bold 13px " + SANS, text, tw, tw);
    const x = 80.5 - t.w / 2;
    g.fillStyle = "rgba(20,50,90,0.9)";
    pen(t, x + 0.8, 10.8, false)(g);
    g.fillStyle = "#FBF3C6";
    pen(t, x, 10, false)(g);
  }
  // 底部标签 32px 高: 未选 = 描边字 + 蓝光; 选中 = 更亮的字 + 铺满整块的青色柔光(没有实底)
  function paintTab(g, env, w, h, text, on) {
    const tw = { Local: 36, Daily: 34, Global: 42, Country: 56 }[text] || w - 10;
    const t = sysText("17px " + SANS, text, tw, tw);
    const x = (w - t.w) / 2 + (on ? 1.5 : 0);
    const face = pen(t, x, 22, false), ink = pen(t, x, 22, true);
    if (on) {
      env.glow(7, "#6DE2FF", 1.2, (tg) => { rr(tg, 2, 3, w - 4, h - 6, 12); tg.fill(); });
      env.glow(2.5, "#6DE2FF", 0.9, face);
      g.fillStyle = "#E4E6EA"; face(g);
      return;
    }
    env.glow(4, "#679DFF", 0.7, face);
    g.lineJoin = "round"; g.lineWidth = 3; g.strokeStyle = "rgba(140,183,248,0.62)"; ink(g);
    g.fillStyle = "rgba(206,218,214,0.96)"; face(g);
  }
  // 返回按钮 90×36 "◇◀ BACK": 平时描边字, 按下时青色柔光
  function paintBack(g, env, on) {
    const t = sysText("16px " + SANS, "BACK", 30, 30);
    const tri = (gg) => { gg.beginPath(); gg.moveTo(24, 16); gg.lineTo(24, 26); gg.lineTo(17.5, 21); gg.closePath(); };
    const face = (tg) => {
      pen(t, 30, 23, false)(tg);
      tri(tg); tg.fill();
    };
    if (on) env.glow(7, "#6DE2FF", 1, (tg) => { rr(tg, 3, 4, 84, 28, 12); tg.fill(); });
    env.glow(3, "#82D2FF", 0.7, face);
    labelIcon(g, env, 13, 18);
    tri(g); g.fillStyle = "rgba(130,214,254,0.4)"; g.fill();
    g.lineWidth = 1; g.strokeStyle = "#5E93D7"; g.stroke();
    g.fillStyle = on ? "#E4E6EA" : "rgba(206,218,214,0.96)";
    pen(t, 30, 23, false)(g);
    if (!on) { g.lineJoin = "round"; g.lineWidth = 3; g.strokeStyle = "rgba(140,183,248,0.62)"; pen(t, 30, 23, true)(g); }
  }
  function paintLoading(g) {
    const t = sysText("25px " + SANS, "Loading...", 111);
    g.fillStyle = "rgba(0,0,0,0.5)";
    pen(t, 4.8, 20.8, false)(g);
    g.fillStyle = "#FFFFFF";
    pen(t, 4, 20, false)(g);
  }
  // 名次数字 8×12: 白色粗体数字, 无光晕
  function paintRankDigit(g, env, d) {
    const t = sysText("bold 15px " + SANS, String(d));
    g.fillStyle = "#FFFFFF";
    pen(t, 4 - t.w / 2, 12, false)(g);
  }
  // 表格 304×383: 半透明深底 + 表头色带 + 分隔线 + 浅色表头字
  function paintRankTable(g, env) {
    const w = 304, h = 383;
    rr(g, 0.5, 0.5, w - 1, h - 1, 9);
    const bg = g.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, "rgba(46,46,46,0.60)"); bg.addColorStop(1, "rgba(40,42,44,0.60)");
    g.fillStyle = bg; g.fill();
    g.save();
    rr(g, 0.5, 0.5, w - 1, h - 1, 9); g.clip();
    g.lineWidth = 9; g.strokeStyle = "rgba(72,92,97,0.4)";
    rr(g, 5, 5, w - 10, h - 10, 6); g.stroke();
    g.fillStyle = "rgba(77,101,97,0.68)"; g.fillRect(0, 3, w, 8);
    g.fillStyle = "rgba(107,119,114,0.73)"; g.fillRect(0, 20, w, 1.5);
    g.fillStyle = "rgba(120,132,130,0.35)";
    g.fillRect(83, 3, 1, h); g.fillRect(218, 3, 1, h);
    g.restore();
    // x = 文字左端; centred=true 时 x 表示中心
    const head = (text, x, centred) => {
      const t = sysText("bold 15px " + SANS, text);
      const face = pen(t, centred ? x - t.w / 2 : x, 19.5, false);
      env.glow(3, "#6DE2FF", 0.7, face);
      g.fillStyle = "#E6F4F6"; face(g);
    };
    head("No.", 41.5, true); head("NAME", 85.5); head("TIME SCORES", 261, true);
    rr(g, 1, 1, w - 2, h - 2, 9); g.lineWidth = 1.5; g.strokeStyle = "rgba(136,255,223,0.22)"; g.stroke();
  }

  const DIGIT26 = [], DIGIT41 = [], SEG = [], RANK8 = [];
  for (let d = 0; d < 10; d++) {
    DIGIT26.push((g, env) => paintDigit(g, env, d, 26, 31, "bold 34px " + ROUNDED, 30, "rgba(67,255,231,0.55)", 2.2, "rgba(255,255,255,0.92)"));
    DIGIT41.push((g, env) => paintDigit(g, env, d, 41, 51, "bold 60px " + ROUNDED, 47, "rgba(222,222,222,0.6)", 1.6, "rgba(195,195,195,0.6)"));
    SEG.push((g, env) => paintSeg(g, env, d));
    RANK8.push((g, env) => paintRankDigit(g, env, d));
  }

  // ================================================================ 场景脚手架
  function newScene(name) {
    const sc = { name, root: new Node(W, H, null), layers: [], areas: [], updaters: [], onDown: null, enterFinish() {} };
    sc.layer = () => { const l = new Node(0, 0, null); sc.root.add(l); sc.layers.push(l); return l; };
    return sc;
  }
  // 最上层的整屏黑块: ChangeScene 用它做 0.5s 淡入 / 0.5s 淡出
  function finishScene(sc) {
    sc.black = rect(0, 0, W, H, "#000000");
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

  // ================================================================ 游戏状态与控件
  let game = null;
  const rnd = (n) => Math.floor(Math.random() * n);

  function setSeg(d, t) {
    const s = Math.floor(t), m = Math.floor(t * 100) % 100;
    d[0].setTile(Math.floor(s / 100) % 10);
    d[1].setTile(Math.floor(s / 10) % 10);
    d[2].setTile(s % 10);
    d[3].setTile(Math.floor(m / 10) % 10);
    d[4].setTile(m % 10);
  }
  // TimeScore(小数点 + 5 位七段码), 数字 32×50, 依次是 百秒/十秒/秒/十分秒/百分秒
  function makeTimer(parent, x, y) {
    const node = new Node(0, 0, null);
    parent.add(node);
    const dot = sprite(x + 91.5, y, 14, 14, "coral", paintCoralDot, 6);
    const d = [0, 32, 64, 100, 132].map((o) => tiled(x + o, y - 38, 32, 50, "seg", SEG, 4));
    node.add(dot);
    d.forEach((s) => node.add(s));
    return { node, dot, d, setTimer(t) { setSeg(d, t); } };
  }
  // 排行榜行里的迷你计时器: UseScore() 把整只计时器缩到 0.26, 各贴图以自身中心为锚点
  function makeMiniTimer(parent, X, Y) {
    const node = new Node(0, 0, null);
    node.visible = false;
    parent.add(node);
    const dot = sprite(X + 14, Y + 5, 14, 14, "coral", paintCoralDot, 6);
    dot.setScale(0.26);
    const d = [-20, -11, -2, 11, 20].map((o) => { const s = tiled(X + o, Y - 18, 32, 50, "seg", SEG, 4); s.setScale(0.26); return s; });
    node.add(dot);
    d.forEach((s) => node.add(s));
    return { node, d, setTimer(t) { setSeg(d, t); } };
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

  // QuestionNode: 个位/十位 41×51 + 一个 22×23 的占位小方框; 子节点用舞台绝对坐标
  function newQuestion(L) {
    const node = new Node(0, 0, null);
    node.visible = false;
    L.add(node);
    const q = {
      node,
      units: tiled(0, 0, 41, 51, "d41", DIGIT41, 6),
      tens: tiled(0, 0, 41, 51, "d41", DIGIT41, 6),
      dot: sprite(8, -34, 22, 23, "qdot", paintQueueDot, 5),
      answered: false, pos: 0, answer: 0, del: false, inUse: false,
      x1: 0, y1: 0, x10: 0, y10: 0
    };
    q.units.visible = false; q.tens.visible = false; q.dot.visible = false;
    q.dot.setScale(0);
    node.add(q.units); node.add(q.tens); node.add(q.dot);
    return q;
  }
  // NextPos(): 队列位置 0→1→2→3→4 各走一步; 位置 0 是刚出生, 位置 5 起不再变化
  function qNextPos(q) {
    if (q.answered) return;
    q.units.clearShapeModifiers(); q.tens.clearShapeModifiers(); q.dot.clearShapeModifiers();
    const p = q.pos;
    if (p === 0) {
      q.dot.visible = true; q.dot.alpha = 0.39215687; q.dot.setPosition(161, 159);
      q.dot.addShapeModifier(new ScaleMod(0.3, 0, 0.48));
      q.units.visible = false; q.units.setScale(0.2); q.units.setPosition(136 + q.x1, 139 + q.y1);
      q.tens.visible = false; q.tens.setScale(0.2); q.tens.setPosition(136 + q.x10, 139 + q.y10);
    }
    if (p === 1) {
      q.dot.setScale(0.48); q.dot.alpha = 0.78431374;
      q.dot.addShapeModifier(new MoveMod(0.3, 161, 149, 159, 159));
    }
    if (p === 2) {
      q.dot.alpha = 1;
      q.dot.addShapeModifier(new MoveMod(0.3, 149, 137, 159, 159));
    }
    if (p === 3) {
      q.dot.setPosition(137, 159);
      q.dot.addShapeModifier(new AlphaMod(0.1, 1, 0));
      q.units.visible = true; q.units.setPosition(112 + q.x1, 139 + q.y1);
      q.units.addShapeModifier(new ScaleMod(0.3, 0.2, 0.4));
      q.units.addShapeModifier(new MoveMod(0.3, 112 + q.x1, 89 + q.x1, 139 + q.y1, 135 + q.y1));
      if (q.answer >= 10) {
        q.tens.visible = true; q.tens.setPosition(112 + q.x10, 139 + q.y10);
        q.tens.addShapeModifier(new ScaleMod(0.3, 0.2, 0.4));
        q.tens.addShapeModifier(new MoveMod(0.3, 112 + q.x10, 89 + q.x10, 139 + q.y10, 135 + q.y10));
      }
    }
    if (p === 4) {
      q.dot.visible = false;
      q.units.addShapeModifier(new ScaleMod(0.3, 0.4, 1));
      q.units.addShapeModifier(new MoveMod(0.3, 89 + q.x1, 39 + q.x1, 135 + q.y1, 122 + q.y1));
      if (q.answer >= 10) {
        q.tens.addShapeModifier(new ScaleMod(0.3, 0.4, 1));
        q.tens.addShapeModifier(new MoveMod(0.3, 89 + q.x10, 39 + q.x10, 135 + q.y10, 122 + q.y10));
      }
    }
    q.pos++;
  }
  function qSetValue(q, v) {
    if (v < 10) {
      q.units.setTile(v);
      q.x1 = 20; q.y1 = 5;
    } else {
      q.units.setTile(v % 10); q.tens.setTile(Math.floor(v / 10));
      q.x1 = 37; q.y1 = 3; q.x10 = 3; q.y10 = 3;
      q.units.setScaleCenter(3, 26); q.tens.setScaleCenter(35, 26);
    }
  }
  // SetAnswer(): 数字向左飞出屏幕, 停 0.2s 后整只节点隐藏并标记待回收
  function qSetAnswer(q) {
    q.answered = true;
    q.units.addShapeModifier(new SequenceMod([
      new MoveMod(0.3, 39 + q.x1, -160 + q.x1, 122 + q.y1, 122 + q.y1),
      new DelayMod(0.2)
    ], () => { q.node.visible = false; q.del = true; }));
    if (q.answer >= 10) q.tens.addShapeModifier(new MoveMod(0.3, 42 + q.x10, -157 + q.x10, 125 + q.y10, 125 + q.y10));
  }

  // ================================================================ 场景:主菜单
  let menuSc = null, gameSc = null, rankSc = null;

  function buildMenu() {
    const sc = newScene("menu");
    const base = sc.layer(), top = sc.layer();
    base.add(sprite(0, 0, W, H, "bg-menu", (g, env) => paintBackground(g, env, false)));
    const mk = (key, x, y, w, h, text, style, onTap) => {
      const hi = style === LABEL.purple ? LABEL.purpleHi : LABEL.pressed;
      return button(base, sc, key, x, y, w, h, [
        (g, env) => paintLabel(g, env, w, h, text, style),
        (g, env) => paintLabel(g, env, w, h, text, hi)
      ], onTap, 10);
    };
    // 坐标 = 贴图区域在 320×480 里的位置; 入场时从屏幕右侧滑到位(见 intro)
    const start = mk("btn-start", 205, 246, 97, 32, "START", LABEL.normal, () => go.game());
    const high = mk("btn-high", 70, 361, 188, 36, "HIGH SCORES", LABEL.normal, () => go.rank());
    const fb = mk("btn-fb", 124, 322, 146, 36, "FACEBOOK", LABEL.normal, () => notice("Facebook is currently unavailable."));
    const more = mk("btn-more", 52, 406, 158, 28, "MORE APPS", LABEL.purple, null);   // 原版跳 Google Play, 测试页不跳转
    const sound = button(base, sc, "btn-sound", 154, 282, 146, 36, [
      (g, env) => paintLabel(g, env, 146, 36, "SOUND", LABEL.normal),
      (g, env) => paintLabel(g, env, 146, 36, "SOUND", LABEL.pressed),
      (g, env) => paintLabel(g, env, 146, 36, "NO SOUND", LABEL.normal),
      (g, env) => paintLabel(g, env, 146, 36, "NO SOUND", LABEL.pressed)
    ], () => { app.sound = !app.sound; }, 10);
    sound.base = () => (app.sound ? 0 : 2);
    sound.release();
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
    // 右上角星标: 本地最好成绩对应的星数
    const star = makeStars(top, 290, 55, "right", 303, 68);
    finishScene(sc);
    // UpdateStar(): 本地榜非空时按最好成绩亮星(带弹出动画); 榜单清空时把星收起(方便调试开关)
    sc.updateStar = () => { star.setTime(app.rank.length ? app.rank[0].time : 100, app.rank.length > 0); };
    sc.enterFinish = () => sc.updateStar();
    // 构造函数里的入场动画: Delay 0.3/0.4/0.5/0.6/0.7 后各用 0.3s 从右侧滑入
    sc.intro = () => {
      const fly = (a, delay, fx, fy, tx, ty) => {
        a.n.setPosition(fx, fy); a.n.clearShapeModifiers();
        a.n.addShapeModifier(new SequenceMod([new DelayMod(delay), new MoveMod(0.3, fx, tx, fy, ty)]));
      };
      fly(start, 0.3, 366, 246, 205, 246);
      fly(sound, 0.4, 326, 282, 154, 282);
      fly(fb, 0.5, 342, 322, 124, 322);
      fly(high, 0.6, 335, 361, 70, 361);
      fly(more, 0.7, 342, 406, 52, 406);
    };
    return sc;
  }

  // ================================================================ 场景:游戏
  function buildGame() {
    const sc = newScene("game");
    const L0 = sc.layer(), L1 = sc.layer(), L2 = sc.layer();
    L0.add(sprite(0, 0, W, H, "bg-game", (g, env) => paintBackground(g, env, true)));
    L0.add(sprite(5, 66, 40, 24, "lbl-next", (g, env) => paintSmallLabel(g, env, 40, 24, "Next", 24), 6));
    L0.add(sprite(234, 66, 80, 24, "lbl-time", (g, env) => paintSmallLabel(g, env, 80, 24, "Time Score", 65), 6));
    const dim = rect(0, 0, W, H, "#000000");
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
    // StarBox(52,185): 面板 + 居中的 StarNode(102,265)
    const boxNode = new Node(0, 0, null);
    boxNode.visible = false;
    const boxPanel = sprite(52, 185, 216, 129, "starbox", paintStarPanel, 8);
    boxNode.add(boxPanel);
    const boxStar = makeStars(boxNode, 102, 265, "center", 160, 250);
    const cells = [];
    for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) cells.push(makeCell(L0, 38 + 61 * c, 180 + 61 * r));
    const timer = makeTimer(L0, 150, 132);
    const questionLayer = L0.add(new Node(0, 0, null));
    const countdownClock = L2.add(new Node(0, 0, null));
    L1.add(dim);
    ready.forEach((s) => L2.add(s));
    L2.add(goSpr); L2.add(over); L2.add(boxNode);
    finishScene(sc);

    const G = game = { time: 0, playing: false, next: 1, used: new Array(50).fill(false), cells, qs: [], pool: [], helpTime: 0, helpUsed: false, msgBox: false, starShown: false, entered: false, phase: "idle" };
    const firstQuestion = () => G.qs.find((q) => !q.answered) || null;

    // AddQuestion(): 队列里已有的节点各前进一位, 再从对象池(15 个)取一个新节点放到队首预览位
    const qAdd = () => {
      for (let i = G.qs.length - 1; i >= 0; i--) qNextPos(G.qs[i]);
      if (G.next > 50) return;
      let q = G.pool.find((n) => !n.inUse);
      if (!q) {
        if (G.pool.length >= 15) return;
        q = newQuestion(questionLayer);
        G.pool.push(q);
      }
      questionLayer.remove(q.node); questionLayer.add(q.node);       // 新节点画在最上层
      q.node.visible = true; q.del = false; q.answered = false; q.pos = 0; q.answer = 0;
      q.x1 = q.y1 = q.x10 = q.y10 = 0;
      q.inUse = true;
      qNextPos(q);
      q.answer = G.next++;
      qSetValue(q, q.answer);
      G.qs.push(q);
    };

    // InitData(): 每局开始时的复位
    sc.initData = () => {
      countdownClock.clearShapeModifiers();
      questionLayer.visible = false;
      for (const s of ready) { s.visible = false; s.clearShapeModifiers(); s.alpha = 1; }
      goSpr.visible = false; goSpr.clearShapeModifiers(); goSpr.alpha = 1; goSpr.setPosition(111, 204);
      over.visible = false; over.clearShapeModifiers(); over.alpha = 1;
      boxNode.visible = false; boxPanel.clearShapeModifiers(); boxPanel.setScale(1);
      dim.visible = true;
      G.time = 0; G.next = 1; G.used = new Array(50).fill(false); G.playing = false;
      G.helpTime = 0; G.helpUsed = false; G.msgBox = false; G.starShown = false; G.entered = false; G.phase = "idle";
      timer.setTimer(0);
      for (const q of G.qs) { q.inUse = false; q.node.visible = false; q.del = false; q.answered = false; }
      G.qs = [];
      for (const c of cells) c.reset();
      qAdd(); qAdd(); qAdd(); qAdd(); qAdd();
      app.dirty = true;
    };

    // Ready(): 3-2-1-go 倒计时, 每次进入游戏场景都会走一遍
    const start = () => { questionLayer.visible = true; dim.visible = false; G.playing = true; G.phase = "play"; app.dirty = true; };
    const show = (s) => {
      for (const digit of ready) digit.visible = false;
      s.clearShapeModifiers(); s.alpha = 0; s.visible = true; s.addShapeModifier(new AlphaMod(0.4, 0, 1)); };
    const drawStart = () => {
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
    sc.enterFinish = () => { if (!G.entered) sc.ready(); };

    const gameOverMessageBox = () => {
      G.msgBox = false;
      openDialog({
        title: "Game Over", score: G.time.toFixed(2), input: true, value: app.name,
        onOk: (name) => { if (name) { app.name = name; addRank(name, G.time); } },
        onClose: () => { if (app.scene === sc && !app.busy) go.menu(); }
      });
    };
    const isStarBox = () => starCount(G.time) > (app.rank.length ? starCount(app.rank[0].time) : 0);
    const showStarBox = () => {
      over.visible = false;
      boxNode.visible = true; G.starShown = true;
      boxPanel.setScale(0); boxPanel.clearShapeModifiers();
      boxPanel.addShapeModifier(new SequenceMod([new ScaleMod(0.2, 0, 1.2), new ScaleMod(0.05, 1.2, 1)]));
      boxStar.setTime(G.time, true);
      app.dirty = true;
    };
    // GameOver(z): z = 是否通关; 通关且成绩更好时弹星框, 否则 3s 后弹成绩录入框
    const gameOver = (z) => {
      G.playing = false; G.msgBox = true; G.phase = "over";
      dim.visible = true;
      over.clearShapeModifiers(); over.alpha = 0; over.visible = true;
      over.addShapeModifier(new AlphaMod(0.2, 0, 1));
      if (z && G.time > 0.1) {
        G.time = Math.floor(G.time * 100) / 100;
        timer.setTimer(G.time);
        if (isStarBox()) { over.addShapeModifier(new SequenceMod([new DelayMod(3)], showStarBox)); return; }
        over.addShapeModifier(new SequenceMod([new DelayMod(3)], gameOverMessageBox));
        return;
      }
      over.addShapeModifier(new SequenceMod([new DelayMod(3)], () => go.menu()));
    };
    sc.gameOver = gameOver;

    const answerCell = (cell, q) => {
      qSetAnswer(q);
      cell.reMake();
      qAdd();
      G.helpTime = G.time; G.helpUsed = false;
      app.dirty = true;
      if (q.answer === 50) gameOver(true);
    };
    const helpOn = () => {
      const q = firstQuestion();
      if (!q) return;
      for (const c of cells) if (c.answer === q.answer) c.light();
    };
    // onSceneTouchEvent(ACTION_DOWN)
    sc.onDown = (x, y) => {
      if (G.starShown) { if (G.msgBox) gameOverMessageBox(); return; }
      if (!G.playing) return;
      const q = firstQuestion();
      for (const cell of cells) {
        if (cell.block || x < cell.x0 || x > cell.x0 + 60 || y < cell.y0 || y > cell.y0 + 60) continue;
        if (q && q.answer === cell.answer) answerCell(cell, q);
        else cell.miss();
        return;
      }
    };
    // Tick(dt): 计时, 300s 强制结束, 2s 无进展给提示, 回收已飞走的数字
    sc.updaters.push((dt) => {
      if (G.qs.some((q) => q.del)) G.qs = G.qs.filter((q) => { if (q.del) { q.inUse = false; return false; } return true; });
      if (!G.playing) return;
      G.time += dt;
      if (G.time > 300) { gameOver(false); return; }
      if (!G.helpUsed && G.time - G.helpTime >= 2) { helpOn(); G.helpUsed = true; }
      timer.setTimer(G.time);
      app.dirty = true;
    });
    // 调试用: 跳过倒计时直接进入进行中状态; hits = 预先答对的题数
    sc.skipCountdown = (t, hits) => {
      countdownClock.clearShapeModifiers();
      questionLayer.visible = true;
      G.entered = true;
      for (const s of ready) { s.visible = false; s.clearShapeModifiers(); }
      goSpr.visible = false; goSpr.clearShapeModifiers();
      dim.visible = false;
      G.playing = true; G.time = t; G.phase = "play";
      for (let i = 0; i < hits; i++) {
        const q = firstQuestion();
        const cell = q && q.answer < 50 && cells.find((c) => c.answer === q.answer && !c.block);
        if (!cell) break;
        answerCell(cell, q);
        advance(1);
        G.playing = true;
      }
      G.time = t; G.helpTime = t;
      timer.setTimer(t);
      app.dirty = true;
    };
    return sc;
  }

  // ================================================================ 场景:排行榜
  function buildRank() {
    const sc = newScene("rank");
    const bottom = sc.layer(), top = sc.layer();
    bottom.add(sprite(0, 0, W, H, "bg-game", (g, env) => paintBackground(g, env, true)));
    button(bottom, sc, "rk-back", -3, 444, 90, 36, [(g, env) => paintBack(g, env, false), (g, env) => paintBack(g, env, true)], () => go.menu(), 6);
    const TABS = [["local", "Local", 86, 50, "local"], ["world", "Global", 141, 54, "global"], ["country", "Country", 197, 66, "country"], ["today", "Daily", 266, 46, "daily"]];
    for (const [id, text, x, w] of TABS) {
      button(bottom, sc, "rk-tab-" + id, x, 446, w, 32, [(g, env) => paintTab(g, env, w, 32, text, true), (g, env) => paintTab(g, env, w, 32, text, false)], () => sc.pressTab(id), 8);
    }
    const L = {};
    for (const [id, , , , banner] of TABS) L[id] = makeRankLayer(bottom, banner);
    L.local.updateData = () => sc.localUpdate();     // 本地榜的数据是现成的, 不走联网分支
    const rows = [];
    for (let i = 0; i < 20; i++) rows.push(makeRankRow(top, 33, 95 + i * 17));
    finishScene(sc);

    // InitRankScene(): 本地表直接摆到位(滑入动画只在切标签时才有), 其余三个标签页挪到屏幕外
    sc.initRank = () => {
      rows.forEach((r) => r.clear());
      for (const id in L) L[id].hide();
      L.local.node.visible = true;
      L.local.setPos(0, 0);
      L.local.loading.visible = false;
      L.local.parsed = true;
      sc.localUpdate();
      app.dirty = true;
    };
    // 本地表从第 2 行开始填(原版下标从 1 起); 行数组只有 0..19, 第 20 条会越界, 所以最多显示 19 条
    sc.localUpdate = () => {
      L.local.loading.visible = false;
      const size = Math.min(19, app.rank.length);
      for (let i = 0; i < size; i++) rows[i + 1].setData(app.rank[i].name, i + 1, app.rank[i].time);
      app.dirty = true;
    };
    sc.isLocalIn = () => L.local.isIn();
    // 四个标签按钮的处理: 只有当前显示的是别的标签页时才切
    sc.pressTab = (id) => {
      const others = {
        local: () => L.world.isIn() || L.country.isIn() || L.today.isIn(),
        world: () => L.local.isIn() || L.country.isIn() || L.today.isIn(),
        country: () => L.local.isIn() || L.world.isIn() || L.today.isIn(),
        today: () => L.local.isIn() || L.world.isIn() || L.country.isIn()
      };
      if (!others[id]()) return;
      rows.forEach((r) => r.clear());
      for (const k in L) if (k !== id) L[k].out();
      L[id].in(id !== "local");
      app.dirty = true;
    };
    return sc;
  }
  // RankLocalLayer / RankWorldLayer: 覆写了 setPosition, 标题/表格/Loading 三件套一起平移
  function makeRankLayer(parent, banner) {
    const node = new Node(0, 0, null);
    const title = sprite(83, 50, 160, 16, "rk-title-" + banner, (g, env) => paintRankTitle(g, env, banner), 6);
    const bg = sprite(6, 69, 304, 383, "rk-table", paintRankTable, 4);
    const loading = sprite(100, 260, 120, 28, "rk-loading", paintLoading, 6);
    node.add(title); node.add(bg); node.add(loading);
    parent.add(node);
    const layer = { node, title, bg, loading, parsed: true };
    layer.setPos = (x, y) => {
      title.setPosition(83 + x, 50 + y);
      bg.setPosition(6 + x, 69 + y);
      loading.setPosition(100 + x, 260 + y);
    };
    layer.isIn = () => bg.x === 6 && layer.parsed;
    layer.hide = () => { node.visible = false; loading.visible = false; layer.setPos(340, 0); };
    // In(): 从屏幕右侧滑入, 带一点回弹(346 → -4 → 16 → 6), 表格到位后刷新数据
    layer.in = (online) => {
      node.visible = true; loading.visible = true; layer.setPos(340, 0);
      layer.parsed = !online;
      const slide = (s, fx, tx, fy, ty, done) => {
        s.clearShapeModifiers();
        s.addShapeModifier(new SequenceMod([new DelayMod(0.2), new MoveMod(0.15, fx, tx, fy, ty), new MoveMod(0.1, tx, tx + 20, ty, ty), new MoveMod(0.1, tx + 20, tx + 10, ty, ty)], done || null));
      };
      slide(title, 423, 73, 50, 50);
      slide(bg, 346, -4, 69, 69, () => layer.updateData());
      slide(loading, 440, 90, 260, 260);
    };
    layer.out = () => { if (layer.isIn()) layer.hide(); };
    // 联网标签页: 原版去 ranking1.westriversw.com 取数据; 测试页不联网, 模拟"请求失败"分支(Loading 消失, 空表)
    layer.updateData = () => {
      layer.parsed = false;
      after(0.8, () => { loading.visible = false; layer.parsed = true; app.dirty = true; }, rankSc);
    };
    layer.hide();
    return layer;
  }
  // RankDataNode(x, y): 星标 / 7 位名次数字 / 名字 / 国旗(本地榜不显示) / 迷你计时器
  function makeRankRow(parent, x, y) {
    const node = new Node(0, 0, null);
    node.visible = false;
    parent.add(node);
    const row = { node, name: "" };
    row.star = makeStars(node, x - 26, y - 7, "compact");
    row.digits = [44, 36, 28, 20, 12, 4, -4].map((o) => tiled(x + o, y, 8, 12, "rk8", RANK8, 2));
    row.digits.forEach((d) => node.add(d));
    row.text = textNode(x + 65, y - 2, () => row.name);
    node.add(row.text);
    row.time = makeMiniTimer(node, x + 220, y);
    row.clear = () => { row.name = ""; row.star.setTime(100, false); node.visible = false; };
    row.setData = (name, i, t) => {
      i = Math.min(i, 999999);
      row.digits.forEach((d, k) => { d.setTile(Math.floor(i / Math.pow(10, k)) % 10); d.visible = k < 2 || i >= Math.pow(10, k); });
      row.name = name;
      row.star.setTime(t, false);
      row.time.node.visible = true;
      row.time.setTimer(t);
      node.visible = true;
    };
    row.clear();
    return row;
  }

  // ================================================================ 导演:定时器 / 转场 / 主循环
  const app = { scene: null, now: 0, timers: [], busy: false, dirty: true, grid: false, sample: true, name: "Player", rank: [], sound: true };

  // after(秒, 回调, 所属场景): 带所属场景的定时器只在该场景是当前场景且不在转场中时触发
  function after(sec, fn, owner) {
    app.timers.push({ at: app.now + sec, fn, owner: owner || null });
  }
  function step(dt) {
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
    for (const u of app.scene.updaters) u(dt);
    updateStatus();
  }
  function advance(sec) {
    const n = Math.max(1, Math.ceil(sec * 60));
    for (let i = 0; i < n; i++) step(sec / n);
    app.dirty = true;
    render();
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
  function addRank(name, time) {
    app.rank.push({ name, time });
    app.rank.sort((a, b) => a.time - b.time);
    if (app.rank.length > 20) app.rank.length = 20;
  }
  // 示例排行榜数据(默认开启, 可在工具栏关掉): 时间升序, 最好成绩 41.52s
  const SAMPLE = [
    ["Player 1", 41.52], ["Player 2", 43.1], ["Player 3", 44.87], ["Player 4", 46.03], ["Player 5", 47.75],
    ["Player 6", 49.2], ["Player 7", 50.61], ["Player 8", 52.34], ["Player 9", 54.08], ["Player 10", 56.4],
    ["Player 11", 58.77], ["Player 12", 61.15]
  ];
  function setSample(on) {
    app.sample = on;
    app.rank = on ? SAMPLE.map((r) => ({ name: r[0], time: r[1] })) : [];
    if (app.scene === menuSc) menuSc.updateStar();
    if (app.scene === rankSc && rankSc.isLocalIn()) rankSc.localUpdate();
    app.dirty = true;
    syncToggles();
  }
  function notice(msg) {
    openDialog({ title: "Notice", msg: msg });
  }

  const go = {
    menu() { changeScene(menuSc); },
    game() { changeScene(gameSc, () => gameSc.initData()); },
    play(t, hit) {
      if (!changeScene(gameSc, () => { gameSc.initData(); gameSc.skipCountdown(t, hit); })) return;
      advance(1.1);
    },
    over() {
      // 示例数据开启时最好成绩是 41.52s(5 星), 45.67s 只有 4 星, 所以走成绩录入框; 关闭时用 70s(0 星)保证不触发星框
      const t = app.rank.length ? 45.67 : 70;
      if (!changeScene(gameSc, () => { gameSc.initData(); gameSc.skipCountdown(t, 0); gameSc.gameOver(true); })) return;
      advance(4.4);
    },
    star() {
      // 27.35s = 8 星(3 金 0 银), 无论示例数据开关都会比最好成绩高, 必出星框
      if (!changeScene(gameSc, () => { gameSc.initData(); gameSc.skipCountdown(27.35, 0); gameSc.gameOver(true); })) return;
      advance(4.4);
    },
    rank() {
      if (!changeScene(rankSc, () => rankSc.initRank())) return;
      advance(1.1);
    },
    intro() {
      if (app.scene === menuSc) { menuSc.intro(); app.dirty = true; return; }
      if (changeScene(menuSc)) after(1.05, () => { if (app.scene === menuSc) menuSc.intro(); });
    }
  };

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
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!app.scene) return;
    ctx.setTransform(S, 0, 0, S, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    app.scene.root.draw(ctx);
    if (app.grid) drawGrid(ctx);
    app.dirty = false;
  }
  function drawGrid(g) {
    g.save();
    g.font = "8px monospace";
    g.textBaseline = "top";
    g.lineWidth = 1 / S;
    for (let x = 0; x <= W; x += 20) {
      const major = x % 100 === 0;
      g.strokeStyle = major ? "rgba(255,80,80,0.8)" : "rgba(255,255,255,0.28)";
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
      if (major) { g.fillStyle = "#FF6B6B"; g.fillText(String(x), x + 2, 2); }
    }
    for (let y = 0; y <= H; y += 20) {
      const major = y % 100 === 0;
      g.strokeStyle = major ? "rgba(255,80,80,0.8)" : "rgba(255,255,255,0.28)";
      g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
      if (major) { g.fillStyle = "#FF6B6B"; g.fillText(String(y), 2, y + 2); }
    }
    g.restore();
  }
  let statusCache = "";
  function updateStatus() {
    let s = "场景: " + (app.scene ? app.scene.name : "-");
    if (app.scene === gameSc && game) {
      s += " · 状态: " + (game.phase === "play" ? "进行中" : game.phase === "ready" ? "倒计时" : game.phase === "over" ? (game.starShown ? "新星" : "结束") : "等待");
      s += " · 用时: " + game.time.toFixed(2) + "s";
    }
    if (app.scene === rankSc) s += " · 本地榜 " + Math.min(19, app.rank.length) + " 条";
    s += " · 缩放: " + S + "x";
    if (s !== statusCache) { statusCache = s; statusEl.textContent = s; }
  }

  // ================================================================ 输入
  function toStage(e) {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height };
  }
  let pressed = null;
  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (app.busy || dialog.open || !app.scene) return;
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
    if (!pressed) return;
    const a = pressed;
    pressed = null;
    a.release();
    app.dirty = true;
    if (a.onTap) a.onTap();
  });
  window.addEventListener("pointercancel", () => {
    if (!pressed) return;
    pressed.release(); pressed = null; app.dirty = true;
  });

  // ---- 系统对话框替身 ----
  const dialog = document.getElementById("u50t-dialog");
  const form = document.getElementById("u50t-form");
  const dlgTitle = document.getElementById("u50t-dlg-title");
  const dlgScore = document.getElementById("u50t-dlg-score");
  const dlgMsg = document.getElementById("u50t-dlg-msg");
  const dlgField = document.getElementById("u50t-dlg-field");
  const dlgInput = document.getElementById("u50t-dlg-input");
  let dlgOnOk = null, dlgOnClose = null;
  function openDialog(o) {
    dlgOnOk = o.onOk || null;
    dlgOnClose = o.onClose || null;
    dlgTitle.textContent = o.title;
    dlgScore.textContent = o.score || "";
    dlgMsg.textContent = o.msg || "";
    dlgField.hidden = !o.input;
    dlgInput.value = o.input ? (o.value || "") : "";
    if (!dialog.open) dialog.showModal();
    if (o.input) { dlgInput.focus(); dlgInput.select(); }
  }
  dialog.addEventListener("cancel", (e) => e.preventDefault());          // setCancelable(false)
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = dlgInput.value.trim(), ok = dlgOnOk;
    dlgOnOk = null;
    dialog.close("ok");
    if (ok) ok(name);
  });
  dialog.addEventListener("close", () => {
    const f = dlgOnClose;
    dlgOnClose = null;
    if (f) f();
  });

  // ================================================================ 启动
  const nav = document.getElementById("u50t-nav");
  const q = (k) => new URLSearchParams(location.search).get(k);
  function syncToggles() {
    nav.querySelectorAll("button[data-go]").forEach((b) => {
      if (b.dataset.go === "grid") b.setAttribute("aria-pressed", String(app.grid));
      if (b.dataset.go === "sample") b.setAttribute("aria-pressed", String(app.sample));
    });
  }
  nav.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-go]");
    if (!b) return;
    const k = b.dataset.go;
    if (k === "grid") { app.grid = !app.grid; app.dirty = true; }
    else if (k === "sample") setSample(!app.sample);
    else if (k === "intro") go.intro();
    else if (k === "over") go.over();
    else if (k === "star") go.star();
    else if (k === "play") go.play(12.34, 7);
    else if (k === "game") go.game();
    else if (k === "rank") go.rank();
    else go.menu();
    syncToggles();
    updateStatus();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || dialog.open) return;
    go.menu();
  });

  function boot() {
    resize();
    menuSc = buildMenu();
    gameSc = buildGame();
    rankSc = buildRank();
    setSample(q("sample") !== "0");
    app.scene = menuSc;
    menuSc.black.visible = false;
    menuSc.enterFinish();
    // 首次启动: 原版启动画面 ≥3s 后直接切到菜单(入场动画此时早已播完), 所以这里也是直接显示菜单
    const s0 = q("scene");
    const t0 = parseFloat(q("t"));
    if (s0 === "game") { go.game(); advance(2.6); }
    else if (s0 === "play") { go.play(isFinite(t0) ? t0 : 12.34, Math.max(0, parseInt(q("hit") || "0", 10) || 0)); }
    else if (s0 === "over") go.over();
    else if (s0 === "star") go.star();
    else if (s0 === "rank") go.rank();
    if (q("intro") === "1") go.intro();
    if (q("grid") === "1") app.grid = true;
    syncToggles();
    updateStatus();
    render();
  }

  window.addEventListener("resize", resize);
  if (window.ResizeObserver) new ResizeObserver(() => resize()).observe(wrap);

  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    step(dt);
    if (app.scene && (app.dirty || hasActive(app.scene.root))) render();
    requestAnimationFrame(frame);
  }

  boot();
  requestAnimationFrame(frame);

  // 调试钩子: 控制台里可用 __u50t.go("play", 30, 12) / __u50t.step(3) / __u50t.state()
  window.__u50t = {
    go: (name, t, hit) => {
      if (name === "play") go.play(t === undefined ? 12.34 : t, hit || 0);
      else if (name === "over") go.over();
      else if (name === "star") go.star();
      else if (name === "game") go.game();
      else if (name === "rank") go.rank();
      else go.menu();
    },
    step: advance,
    state: () => ({ scene: app.scene && app.scene.name, busy: app.busy, scale: S, time: game && game.time, phase: game && game.phase, rank: app.rank.length })
  };
})();
