/* character.js - the kit's PLACEHOLDER character: a plain grey block with two dot eyes. It exists so a new film's
   scenes run before the film has a character. While the film has a mascot and a scene creates one, the render refuses a
   film that still ships this file (kit.js raises a `mascot-character:` violation). The mascot step replaces it with the
   film's own character and sets its `source`: the product's own mascot, the person's attached image, or one designed
   for the product when the person asks for that. With no mascot for the film, this file stays and no scene creates one.
   Never keep or recolour this one for a film that has a mascot.
   Contract: CONTRACT.md "Mascots" (Mascot.register). Rig units: ground point (0,0), up is -y, faces +x. */
(function () {
  'use strict';
  const INK = '#19191B';
  Mascot.register({
    name: 'placeholder',
    placeholder: true,
    box: { w: 60, h: 70, legs: 0, headW: 60 },
    variants: { plain: { color: '#9A9AA0' } },
    build(ctx) {
      const { S } = ctx;
      S('rect', { x: -30, y: -70, width: 60, height: 70, rx: 14, fill: ctx.color, stroke: INK, 'stroke-width': 2.4 }, ctx.layer('body'));
      const eyes = [10, 22].map((x) => S('circle', { cx: x, cy: -48, r: 3.2, fill: INK }, ctx.layer('face')));
      return { eyes };
    },
    draw(parts, P) {
      const open = Math.max(0.1, 1 - P.lidT);
      parts.eyes.forEach((e, i) => {
        e.setAttribute('cx', 10 + i * 12 + P.lx * 1.5);
        e.setAttribute('cy', -48 + P.ly * 1.5);
        e.setAttribute('transform', `translate(0 ${-48 + P.ly * 1.5}) scale(1 ${open.toFixed(3)}) translate(0 ${48 - P.ly * 1.5})`);
      });
    },
    points() {
      return { prop: [30, -35, 0], head: [0, -70], eye: [16, -48], feet: [0, 0] };
    },
  });
})();
