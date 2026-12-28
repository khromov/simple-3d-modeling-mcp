// Phone stand
width = 80;
angle = 60;
wall  = 3;
slot  = 0;      // cable slot width
cut   = 1;      // 0..1: how far the slot is cut (for the trailer's morph)
part  = "all";  // or one of the parts, on its own

$fn = 48;
depth = 84;     // front to back
back  = 82;     // length of the back plate
lip   = 14;     // height of the lip
seat  = 16;     // room for the phone
hinge = 14;     // where the back plate starts

difference() {
  union() {
    if (part == "all" || part == "base") base();
    if (part == "all" || part == "back") back();
    if (part == "all" || part == "lip")  lip();
    if (part == "all" || part == "ribs") ribs();
  }
  if (slot > 0) cable_slot();
}

module plate(size, r) {
  linear_extrude(wall) hull() {
    square([size.x, 1]);
    for (x = [r, size.x - r]) translate([x, size.y - r]) circle(r);
  }
}

module base() {
  translate([width / 2, depth / 2]) linear_extrude(wall)
    offset(8) square([width - 16, depth - 16], center = true);
}

module back() {
  translate([0, hinge + seat * 0.5, 0]) rotate([angle, 0, 0]) plate([width, back], 12);
}

// The seat the phone stands on, square to the back plate, and its lip.
module lip() {
  translate([0, hinge + seat * 0.5, 0]) rotate([angle, 0, 0])
    translate([0, 14, 0]) {
      cube([width, wall, wall + seat]);
      translate([0, 0, wall + seat - 0.01]) cube([width, lip, wall]);
    }
}

module ribs() {
  y0 = hinge + seat * 0.5;
  for (x = [0, width - wall]) translate([x, 0, 0]) rotate([90, 0, 90]) linear_extrude(wall)
    polygon([[y0 - 1, 0.5], [depth - 12, 0.5], [y0 - 1 + 58 * cos(angle), 58 * sin(angle)]]);
}

module cable_slot() {
  y0 = hinge + seat * 0.5;
  translate([width / 2, y0, 0]) rotate([angle, 0, 0]) hull() for (y = [6, 6 + 44 * cut])
    translate([0, y, -6]) cylinder(d = slot, h = 60);
}
