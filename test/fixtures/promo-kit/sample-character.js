/* A test character that is NOT Worca's: a teardrop with a tail fin, one eye, no nose, no antennae, no legs. It proves the
   engine animates any body plan. It lives in the tests, never in the kit: a kit sample would become the house mascot. */
(function () {
  'use strict';
  const INK = '#19191B';
  Mascot.register({
    name: 'drop',
    box: { w: 56, h: 80, legs: 0, headW: 50 },
    variants: {
      plain: { color: '#5B9BD5' },
      mint: { color: '#6DBF9B', head: 'beanie', prop: 'magnifier' },
      plum: { color: '#9A6BC4', face: 'glasses', prop: 'clipboard', neck: 'tie' },
    },
    build(ctx) {
      const { S } = ctx;
      const fin = S('path', { d: 'M-24 -22C-40 -34 -44 -14 -34 -8C-44 -2 -38 16 -24 -2Z', fill: ctx.color, stroke: INK, 'stroke-width': 2 }, ctx.layer('back'));
      S('path', { d: 'M0 -80C10 -62 28 -44 28 -26C28 -10 16 0 0 0C-16 0 -28 -10 -28 -26C-28 -44 -10 -62 0 -80Z', fill: ctx.color, stroke: INK, 'stroke-width': 2.4, 'stroke-linejoin': 'round' }, ctx.layer('body'));
      const eye = S('g', {}, ctx.layer('face'));
      S('circle', { cx: 0, cy: 0, r: 7, fill: '#fff', stroke: INK, 'stroke-width': 1.6 }, eye);
      const pupil = S('circle', { cx: 1.5, cy: 0, r: 3.2, fill: INK }, eye);
      return { fin, eye, pupil };
    },
    draw(parts, P) {
      parts.fin.setAttribute('transform', `rotate(${(P.antW * 12 + P.antD * 8).toFixed(2)} -24 -10)`);
      parts.eye.setAttribute('transform', `translate(10 -40) scale(${P.eS.toFixed(3)} ${Math.max(0.1, 1 - P.lidT).toFixed(3)})`);
      parts.pupil.setAttribute('cx', (1.5 + P.lx * 2).toFixed(2));
      parts.pupil.setAttribute('cy', (P.ly * 2).toFixed(2));
    },
    points(P) {
      const a = (4 + P.nA) * Math.PI / 180;
      return { prop: [30, -38, a], head: [2, -80], eye: [10, -40], feet: [0, 0] };
    },
    wear: {
      bow: { slot: 'head', top: -8, build(g) { g.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'path')).setAttribute('d', 'M4 -44L-8 -54L-8 -34ZM4 -44L16 -54L16 -34Z'); } },
    },
    props: {
      leaf: {
        attach: 'prop', grip: [0, 0], rot: 0,
        build(g) { const p = g.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'path')); p.setAttribute('d', 'M0 0C8 -14 22 -8 26 0C14 10 4 8 0 0Z'); p.setAttribute('fill', '#5BAE5B'); },
      },
    },
  });
})();
