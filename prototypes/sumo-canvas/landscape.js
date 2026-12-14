// Stable world-space decoration: navigation never changes the layout of a block.
function noise(x, y) {
  const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return n - Math.floor(n);
}
function disk(c, x, y, r, color) {
  c.fillStyle = color;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
}
function texture(size, meters, paint) {
  const tile = document.createElement("canvas");
  tile.width = tile.height = size;
  paint(tile.getContext("2d"), size);
  const pattern = bg.createPattern(tile, "repeat");
  pattern.setTransform(new DOMMatrix().scale(meters / size));
  return pattern;
}
const stone = texture(64, 2, (c, s) => {
  c.fillStyle = "#e9e2d2";
  c.fillRect(0, 0, s, s);
  for (let i = 0; i < 4; i++)
    for (let j = -1; j < 2; j++) {
      c.fillStyle = (i + j) % 2 ? "#d6cfc0" : "#dcd6c9";
      c.fillRect(j * 32 + (i % 2) * 16, i * 16, 31, 15);
    }
});
const asphalt = texture(256, 24, (c, s) => {
  c.fillStyle = "#465361";
  c.fillRect(0, 0, s, s);
  for (let i = 0; i < 17000; i++) {
    c.fillStyle = i % 2 ? "#ffffff0b" : "#10182415";
    c.fillRect(noise(i, 1) * s, noise(i, 2) * s, 1, 1);
  }
});
const lawn = texture(1024, 154, (c, s) => {
  c.fillStyle = "#c7dbac";
  c.fillRect(0, 0, s, s);
  for (let i = 0; i < 140; i++) {
    let x = noise(i, 1) * s,
      y = noise(i, 2) * s,
      r = 15 + noise(i, 3) * 90;
    for (let a of [-s, 0, s])
      for (let b of [-s, 0, s]) disk(c, x + a, y + b, r, i % 2 ? "#8cb67314" : "#f4e89a14");
  }
  for (let i = 0; i < 6000; i++)
    disk(c, noise(i, 1) * s, noise(i, 4) * s, 0.4 + noise(i, 5), i % 3 ? "#5084522b" : "#fff6ba88");
});
const crowns = Array.from({ length: 12 }, (_, i) => {
  const tile = document.createElement("canvas");
  tile.width = tile.height = 160;
  const c = tile.getContext("2d");
  const hue = [88, 101, 133, 144, 76, 116][i % 6];
  for (const [dx, dy, l] of [
    [12, 15, 0],
    [0, 0, 32],
    [-3, -5, 42],
    [-10, -13, 51],
  ]) {
    const color = l ? `hsl(${hue} 33% ${l}%)` : "#273e3552";
    disk(c, 72 + dx, 72 + dy, 47, color);
    for (let j = 0; j < 12; j++)
      disk(
        c,
        72 + dx + Math.cos(j * 0.524) * 37,
        72 + dy + Math.sin(j * 0.524) * 37,
        15 + noise(i, j) * 11,
        color,
      );
  }
  for (let j = 0; j < 24; j++) {
    const a = j * 2.4,
      r = noise(i, j) * 45;
    disk(
      c,
      62 + r * Math.cos(a),
      59 + r * Math.sin(a),
      5 + noise(i + 8, j) * 10,
      j % 3 ? "#f8ff9e26" : "#143b3318",
    );
  }
  return tile;
});
function tree(x, y, r) {
  const tile = crowns[Math.floor(noise(x, y) * crowns.length)];
  bg.drawImage(tile, x - r * 1.2, y - r * 1.2, r * 2.65, r * 2.65);
}
function terrain(nodes) {
  const decor = $("#decor").checked;
  const left = cx - w / 2 / z,
    top = -cy - h / 2 / z;
  bg.fillStyle = z < 1.1 ? "#e4ecde" : decor ? lawn : "#e1e8db";
  bg.fillRect(left - 1, top - 1, w / z + 2, h / z + 2);
  if (decor && z >= 0.3) {
    if (z >= 1.1)
      for (let i = Math.floor(left / 15) - 1; i < (left + w / z) / 15 + 1; i++)
        for (let j = Math.floor(top / 15) - 1; j < (top + h / z) / 15 + 1; j++) {
          if (noise(i, j) < 0.62) continue;
          for (let k = 0; k < 4; k++)
            tree(i * 15 + noise(i + k, j) * 11, j * 15 + noise(j - k, i) * 11, 1.3 + noise(i - k, j) * 2.7);
        }
    for (const e of roads) {
      for (let i = 1; i < e.shape.length; i++) {
        const [x, y] = e.shape[i - 1],
          [u, v] = e.shape[i],
          len = Math.hypot(u - x, v - y);
        bg.save();
        bg.translate(x, -y);
        bg.rotate(Math.atan2(y - v, u - x));
        for (let m = 9; m < len - 4; m += z < 1.1 ? 18 : 9)
          for (const sign of [-1, 1])
            tree(m, sign * (e.lanes.length * 1.6 + 6.1), (z < 1.1 ? 4 : 2.5) + noise(m, x));
        bg.restore();
      }
    }
  }
  const blocks = buildings.filter(visible);
  bg.save();
  bg.translate(2.5, 4);
  bg.fillStyle = "#2b493434";
  for (const b of blocks) bg.fill(b.p);
  bg.restore();
  for (const b of blocks) {
    bg.fillStyle = "#f7f3e6";
    bg.fill(b.p);
    stroke(bg, b.p, "#b9b8a8", 0.45);
    if (z > 0.6) {
      bg.save();
      bg.clip(b.p);
      stroke(bg, b.p, "#d9d7c9", 2.2);
      stroke(bg, b.p, "#fffef8", 1.1);
      bg.restore();
    }
  }
  bg.lineJoin = "round";
  bg.lineCap = "round";
  if (z < 1.1) {
    for (const e of roads) stroke(bg, e.p, "#a6b5b0", Math.max(2 / z, 3.2 * e.lanes.length + 1));
    for (const e of roads) stroke(bg, e.p, "#fffef8", Math.max(1.2 / z, 3.2 * e.lanes.length));
    bg.fillStyle = "#fffef8";
    for (const j of nodes) bg.fill(j.p);
    return;
  }
  for (const [margin, paint] of [
    [3.5, "#81947e"],
    [3.25, decor ? stone : "#d8d3c3"],
    [0.66, "#87918e"],
    [0.5, "#fff8df"],
    [0.18, "#323c47"],
  ]) {
    for (const l of lanes) stroke(bg, l.p, paint, l.width + margin * 2);
    for (const j of nodes) stroke(bg, j.p, paint, margin * 2);
  }
  bg.lineCap = "butt";
  for (const l of lanes) stroke(bg, l.p, asphalt, l.width + 0.12);
  bg.fillStyle = asphalt;
  for (const j of nodes) bg.fill(j.p);
  for (const l of lanes) {
    stroke(bg, l.p, "#16283c17", 2.1);
    stroke(bg, l.p, "#8795aa19", 1.22);
  }
  for (const e of roads) {
    for (const [sign, l] of [
      [1, e.lanes[0]],
      [-1, e.lanes.at(-1)],
    ]) {
      const line = l.shape.map(([x, y], i) => {
        const a = l.shape[Math.max(0, i - 1)],
          b = l.shape[Math.min(i + 1, l.shape.length - 1)],
          dx = b[0] - a[0],
          dy = b[1] - a[1],
          r = (sign * (l.width / 2 - 0.23)) / (Math.hypot(dx, dy) || 1);
        return [x + r * dy, y - r * dx];
      });
      stroke(bg, path(line).p, sign > 0 ? "#f8f5e6" : "#f9c967", 0.13);
    }
    for (const incoming of [true, false]) {
      const [x, y] = incoming ? e.shape.at(-1) : e.shape[0];
      if (!scene.crossings.some(([a, b]) => Math.hypot(x - a, y - b) < 3.6)) continue;
      const l = incoming ? e.lanes[0] : e.lanes.at(-1);
      laneEnd(bg, incoming ? l : { shape: [l.shape[1], l.shape[0]] });
      bg.fillStyle = "#fffbeddd";
      const width = e.lanes.reduce((n, l) => n + l.width, 0);
      for (let d = 0.26; d < width - 0.45; d += 0.96) bg.fillRect(2.1, l.width / 2 - d - 0.47, 3.5, 0.47);
      bg.restore();
    }
  }
}
function labels() {
  if (z > 10) return;
  bg.save();
  bg.setTransform(dpr, 0, 0, dpr, 0, 0);
  bg.font = "600 12px system-ui";
  bg.textAlign = "center";
  bg.textBaseline = "middle";
  const placed = [];
  for (const e of roads) {
    if (!e.name || e.lanes.length < 2) continue;
    for (let i = 1; i < e.shape.length; i++) {
      const [x, y] = e.shape[i - 1],
        [u, v] = e.shape[i],
        dx = (u - x) * z,
        dy = (y - v) * z,
        len = Math.hypot(dx, dy);
      if (len < 110) continue;
      const ax = w / 2 + (x - cx) * z,
        ay = h / 2 + (cy - y) * z;
      const t = Math.min(
        1 - 60 / len,
        Math.max(
          60 / len,
          ((w / 2 - ax) * dx + (h / 2 - ay) * dy) / (len * len) +
            ((e.lanes[0].links.length ? -1 : 1) * Math.min(46 * z, len * 0.22)) / len,
        ),
      );
      const px = ax + t * dx,
        py = ay + t * dy;
      if (
        px < 60 ||
        px > w - 60 ||
        py < 73 ||
        py > h - 90 ||
        placed.some((p) => p.name === e.name || Math.hypot(p.x - px, p.y - py) < 110)
      )
        continue;
      placed.push({ x: px, y: py, name: e.name });
      bg.save();
      bg.translate(px, py);
      bg.rotate(Math.atan2(dy, dx) + (dx < 0 ? Math.PI : 0));
      const offset = z < 1.1 ? -12 : (e.lanes.length * 1.6 + 2) * z;
      bg.strokeStyle = "#fffff6ea";
      bg.lineWidth = 3;
      bg.strokeText(e.name, 0, offset);
      bg.fillStyle = "#405451";
      bg.fillText(e.name, 0, offset);
      bg.restore();
    }
  }
  bg.restore();
}
