/** The phone that stands in the stand, with a picture in the project's colours on its screen. */

import { ExtrudeGeometry, Group, Mesh, MeshLambertMaterial, Shape } from "three";
import { Card, text } from "./cards.js";
import { edgesOf, inkLines } from "./stand.js";
import { C } from "./theme.js";

export function buildPhone(): Group {
  const g = new Group();
  const r = 9, w = 72, h = 148;
  const outline = new Shape();
  outline.moveTo(-w / 2 + r, -h / 2).lineTo(w / 2 - r, -h / 2).absarc(w / 2 - r, -h / 2 + r, r, -Math.PI / 2, 0, false)
    .lineTo(w / 2, h / 2 - r).absarc(w / 2 - r, h / 2 - r, r, 0, Math.PI / 2, false)
    .lineTo(-w / 2 + r, h / 2).absarc(-w / 2 + r, h / 2 - r, r, Math.PI / 2, Math.PI, false)
    .lineTo(-w / 2, -h / 2 + r).absarc(-w / 2 + r, -h / 2 + r, r, Math.PI, Math.PI * 1.5, false);
  const body = new Mesh(new ExtrudeGeometry(outline, { depth: 8, bevelEnabled: false, curveSegments: 16 }), new MeshLambertMaterial({ color: "#2b2d31" }));
  const screen = new Card(66, 142, 0.1, (c, cw, ch) => {
    c.beginPath(); c.roundRect(0, 0, cw, ch, 6.5); c.clip();
    c.fillStyle = C.blue; c.fillRect(0, 0, cw, ch);
    c.fillStyle = C.yellow; c.beginPath(); c.arc(cw * 0.72, ch * 0.66, 30, 0, 7); c.fill();
    c.fillStyle = C.red; c.fillRect(0, ch * 0.7, cw * 0.55, ch);
    c.fillStyle = C.paper; c.beginPath(); c.moveTo(cw * 0.3, ch); c.lineTo(cw, ch * 0.76); c.lineTo(cw, ch); c.fill();
    text(c, "10:10", cw / 2, 37, 21, { weight: 560, color: "#ffffff", align: "center" });
    c.fillStyle = "#101216"; c.beginPath(); c.roundRect(cw / 2 - 9, 4, 18, 5, 2.5); c.fill();
  }, { glow: 0.6 });
  (screen.mesh.material as MeshLambertMaterial[]).forEach((m, i) => { m.visible = i === 4; m.transparent = true; });
  screen.mesh.castShadow = false;
  screen.group.position.z = 8.25;
  body.castShadow = body.receiveShadow = true;
  const edge = edgesOf(body.geometry, inkLines("#0c0d0f", 2));
  g.add(body, screen.group, edge);
  return g;
}
