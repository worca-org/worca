(function () {
  'use strict';

  var NS = 'worca-design';
  var VERSION = 1;
  var SECTION_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
  // Why: A copy of the cap in src/shared: raised there alone, this frame refuses every larger plan.
  var MAX_SECTIONS = 40;
  var ERR_MESSAGE_MAX = 300;
  var NONCE_RE = /^#n=([^&#]{1,256})/;
  var MODE_RE = /\/(build|run)\/[^/]*$/;
  var PARENT_TYPES = ['hello', 'plan', 'section', 'css', 'scroll', 'pick', 'goto', 'board', 'play', 'pause', 'seek'];
  var IGNORED = { build: ['pick', 'goto', 'play', 'pause', 'seek'], run: ['plan', 'section', 'css', 'board'] };
  var BOARD_SPACE_MAX = 200;
  var BOARD_RADIUS_MAX = 16;
  var BOARD_BG_RE = /^#[0-9a-fA-F]{6}$/;
  var BOARD_VARS = [['cols', 'cols', ''], ['s', 's', ''], ['gap', 'gap', 'px'], ['pad', 'pad', 'px'], ['padB', 'pad-b', 'px'],
    ['r', 'r', 'px'], ['bg', 'bg', '']];
  var FILM_TIME_STEP = 0.1;

  function isSectionId(v) { return typeof v === 'string' && SECTION_ID_RE.test(v); }
  function isRev(v) { return Number.isSafeInteger(v) && v >= 0; }
  function isFiniteNumber(v) { return typeof v === 'number' && isFinite(v); }
  function inRange(v, lo, hi) { return isFiniteNumber(v) && v >= lo && v <= hi; }

  function bodyProblem(d) {
    switch (d.t) {
      case 'hello':
        return d.mode === 'build' || d.mode === 'run' ? '' : 'hello.mode must be "build" or "run"';
      case 'plan':
        if (!Array.isArray(d.sections)) return 'plan.sections must be an array';
        if (d.sections.length > MAX_SECTIONS) return 'plan.sections holds more than ' + MAX_SECTIONS + ' sections';
        for (var i = 0; i < d.sections.length; i++) {
          var s = d.sections[i];
          if (!s || typeof s !== 'object' || !isSectionId(s.id)) return 'plan.sections[' + i + '].id is not a section id';
        }
        return '';
      case 'section':
        if (!isSectionId(d.id)) return 'section.id is not a section id';
        if (!isRev(d.rev)) return 'section.rev must be a non-negative integer';
        if (typeof d.html !== 'string') return 'section.html must be a string';
        return typeof d.final === 'boolean' ? '' : 'section.final must be a boolean';
      case 'css':
        if (!isSectionId(d.file)) return 'css.file must be tokens, global or a section id';
        if (!isRev(d.rev)) return 'css.rev must be a non-negative integer';
        if (typeof d.text !== 'string') return 'css.text must be a string';
        return typeof d.final === 'boolean' ? '' : 'css.final must be a boolean';
      case 'scroll':
        if (!isSectionId(d.id) && !isFiniteNumber(d.y)) return 'scroll needs a section id or a finite y';
        return d.ms === undefined || (isFiniteNumber(d.ms) && d.ms >= 0) ? '' : 'scroll.ms must be a finite number of at least 0';
      case 'pick':
        return typeof d.on === 'boolean' ? '' : 'pick.on must be a boolean';
      case 'goto':
        return isRev(d.index) ? '' : 'goto.index must be a non-negative integer';
      case 'board':
        if (!Number.isSafeInteger(d.cols) || d.cols < 1 || d.cols > MAX_SECTIONS) return 'board.cols must be an integer from 1 to ' + MAX_SECTIONS;
        if (!isFiniteNumber(d.s) || d.s <= 0 || d.s > 1) return 'board.s must be a number above 0 and at most 1';
        if (!inRange(d.gap, 0, BOARD_SPACE_MAX)) return 'board.gap must be a number from 0 to ' + BOARD_SPACE_MAX;
        if (!inRange(d.pad, 0, BOARD_SPACE_MAX)) return 'board.pad must be a number from 0 to ' + BOARD_SPACE_MAX;
        if (!inRange(d.padB, 0, BOARD_SPACE_MAX)) return 'board.padB must be a number from 0 to ' + BOARD_SPACE_MAX;
        if (!inRange(d.r, 0, BOARD_RADIUS_MAX)) return 'board.r must be a number from 0 to ' + BOARD_RADIUS_MAX;
        return typeof d.bg === 'string' && BOARD_BG_RE.test(d.bg) ? '' : 'board.bg must be a #rrggbb colour';
      case 'play':
        return '';
      case 'pause':
        return '';
      case 'seek':
        return isFiniteNumber(d.at) && d.at >= 0 ? '' : 'seek.at must be a finite number of at least 0';
    }
    return '';
  }

  function canvasOf(c) {
    if (!c || typeof c !== 'object' || typeof c.w !== 'number' || !isFinite(c.w) || c.w <= 0) return null;
    return { w: c.w, h: typeof c.h === 'number' && isFinite(c.h) && c.h > 0 ? c.h : 0 };
  }

  var RAW_TEXT = ['script', 'style', 'textarea', 'title', 'xmp', 'noembed', 'noframes', 'iframe'];
  var RAW_NAME_MAX = 8;
  var ENTITY_MAX = 40;

  function isLetter(c) { return (c >= 65 && c <= 90) || (c >= 97 && c <= 122); }
  function isTagSpace(c) { return c === 9 || c === 10 || c === 12 || c === 13 || c === 32; }
  function isEntityChar(c) { return c === 35 || (c >= 48 && c <= 57) || isLetter(c); }
  function asciiLower(s) { return s.replace(/[A-Z]/g, function (m) { return m.toLowerCase(); }); }

  function nameEnd(s, j) {
    var n = s.length;
    for (; j < n; j++) {
      var c = s.charCodeAt(j);
      if (isTagSpace(c) || c === 47 || c === 62) break;
    }
    return j;
  }

  function attrsEnd(s, j) {
    var n = s.length;
    while (j < n) {
      var c = s.charCodeAt(j++);
      if (c === 62) return j;
      if (c !== 61) continue;
      while (j < n && isTagSpace(s.charCodeAt(j))) j++;
      c = s.charCodeAt(j);
      if (c === 34 || c === 39) {
        j = s.indexOf(s.charAt(j), j + 1);
        if (j === -1) return -1;
        j++;
      }
    }
    return -1;
  }

  function gtEnd(s, j) {
    var k = s.indexOf('>', j);
    return k === -1 ? -1 : k + 1;
  }

  function commentEnd(s, j) {
    for (var k = j; (k = s.indexOf('--', k)) !== -1; k++) {
      var c = s.charCodeAt(k + 2);
      if (c === 62) return k + 3;
      if (c === 33 && k >= j + 2 && s.charCodeAt(k + 3) === 62) return k + 4;
    }
    return -1;
  }

  function rawTextEnd(s, j, name) {
    var n = s.length;
    for (var k = j; (k = s.indexOf('</', k)) !== -1; k += 2) {
      var after = k + 2 + name.length;
      if (after >= n) return -1;
      var c = s.charCodeAt(after);
      if ((isTagSpace(c) || c === 47 || c === 62) && asciiLower(s.slice(k + 2, after)) === name) return attrsEnd(s, after);
    }
    return -1;
  }

  function safePrefix(html) {
    var s = String(html);
    var n = s.length;
    var i = 0;
    for (var lt; (lt = s.indexOf('<', i)) !== -1;) {
      if (lt === n - 1) return s.slice(0, lt);
      var c = s.charCodeAt(lt + 1);
      var end;
      if (isLetter(c)) {
        var ne = nameEnd(s, lt + 1);
        end = attrsEnd(s, ne);
        if (end !== -1 && ne - lt - 1 <= RAW_NAME_MAX) {
          var name = asciiLower(s.slice(lt + 1, ne));
          if (RAW_TEXT.indexOf(name) !== -1) end = rawTextEnd(s, end, name);
        }
      } else if (c === 47) {
        end = isLetter(s.charCodeAt(lt + 2)) ? attrsEnd(s, nameEnd(s, lt + 2)) : gtEnd(s, lt + 2);
      } else if (c === 33) {
        end = s.startsWith('--', lt + 2) ? commentEnd(s, lt + 2) : gtEnd(s, lt + 2);
      } else if (c === 63) {
        end = gtEnd(s, lt + 2);
      } else {
        i = lt + 1;
        continue;
      }
      if (end === -1) return s.slice(0, lt);
      i = end;
    }
    var last = n ? s.charCodeAt(n - 1) : 0;
    if (last >= 0xd800 && last <= 0xdbff) return s.slice(0, n - 1);
    var j = n;
    while (j > 0 && n - j < ENTITY_MAX && isEntityChar(s.charCodeAt(j - 1))) j--;
    return j > 0 && s.charCodeAt(j - 1) === 38 ? s.slice(0, j - 1) : s;
  }

  function cutCss(text) {
    var s = String(text);
    var n = s.length;
    var depth = 0;
    var cut = 0;
    scan: for (var i = 0; i < n; i++) {
      var c = s.charCodeAt(i);
      if (c === 47 && s.charCodeAt(i + 1) === 42) {
        i = s.indexOf('*/', i + 2);
        if (i === -1) break;
        i++;
      } else if (c === 34 || c === 39) {
        for (i++; ; i++) {
          if (i >= n) break scan;
          var d = s.charCodeAt(i);
          if (d === c) break;
          if (d === 10 || d === 12 || d === 13) { i--; break; }
          if (d === 92) i++;
        }
      } else if (c === 92) {
        i++;
      } else if (c === 123) {
        depth++;
      } else if (c === 125 && depth > 0 && --depth === 0) {
        cut = i + 1;
      }
    }
    return s.slice(0, cut);
  }

  var STRIP_SELECTOR = 'script,iframe,frame,frameset,object,embed,applet,base,meta[http-equiv]';
  var ANIMATIONS = 'set,animate';
  var HREF_NAME_RE = /(^|:)href$/;
  var URL_ATTRS = ['href', 'xlink:href', 'src', 'action', 'formaction', 'data'];
  // Why: A browser also drops control characters here, so testing only spaces would let a script URL through.
  var URL_JUNK_RE = /[\x00-\x20]/g;
  var SCRIPT_URL_RE = /^(javascript|vbscript):/i;
  var EST_HEIGHT_MAX = 20000;

  var BEAT_MS = 125;
  var SETTLE_MS = 250;
  var SETTLE_MAX = 24;
  var SETTLE_KEYFRAMES = [{ opacity: 0.35 }, { opacity: 1 }];
  var REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
  var GHOST_ID = 'worca-ghost';
  var GHOST_HOLD_MS = 600000;
  var GHOST_SETTLE_MS = 550;
  var GHOST_A = 'calc(.05em + 2.2px)';
  var GHOST_ON = { textShadow: GHOST_A + ' calc(' + GHOST_A + ' * -.8) 0 rgb(255 159 10 / .5), calc(' + GHOST_A + ' * -1.25) calc(' + GHOST_A + ' * .7) 0 rgb(255 255 255 / .34)', opacity: 0.72 };
  var GHOST_OFF = { textShadow: '0 0 0 rgb(255 159 10 / 0), 0 0 0 rgb(255 255 255 / 0)', opacity: 1 };
  var SCROLL_TWEEN_MAX_MS = 400;
  var SCROLL_LAND_SLACK_MS = 60;
  var PERSON_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'];

  var RECT_MAX = 2e5;
  var MARKS_MAX = 24;
  var NO_MARK = ['style', 'link', 'title', 'template'];
  var MEDIA = ['img', 'svg', 'canvas', 'video', 'picture'];
  var NO_TAIL_TEXT = ['style', 'script', 'noscript', 'template'];

  var PICK_PATH_MAX = 512;
  var PICK_TEXT_MAX = 200;
  var PICK_HTML_MAX = 2048;
  var SCROLL_BEHAVIORS = ['auto', 'instant', 'smooth'];

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var MATHML_NS = 'http://www.w3.org/1998/Math/MathML';

  function descriptorOf(proto, name) {
    for (var p = proto; p; p = Object.getPrototypeOf(p)) {
      var desc = Object.getOwnPropertyDescriptor(p, name);
      if (desc) return desc;
    }
    return undefined;
  }

  function member(proto, name) {
    var desc = descriptorOf(proto, name);
    return desc && (desc.get || desc.value);
  }

  var NODE_MEMBERS = ['nodeType', 'parentNode', 'parentElement', 'firstChild', 'nextSibling', 'isConnected', 'textContent',
    'appendChild', 'insertBefore', 'isEqualNode', 'localName', 'namespaceURI', 'attributes', 'lastElementChild',
    'previousElementSibling', 'outerHTML', 'scrollWidth', 'scrollHeight', 'clientWidth', 'clientHeight', 'hasAttribute',
    'getAttribute', 'setAttribute', 'removeAttributeNode', 'querySelectorAll', 'closest', 'getBoundingClientRect', 'remove',
    'replaceWith', 'animate'];
  var NODE_API = {};
  // Why: Page markup can shadow DOM members (`<input name="attributes">` in a form, `<img name="body">`
  // on document). Read directly, they let handlers past strip() and break merges.
  function nodeCall(name, node) {
    return NODE_API[name].apply(node, Array.prototype.slice.call(arguments, 2));
  }

  // Why: All that morphdom reads: leave one out and a form control of that name keeps old text on the page.
  var MORPH_MEMBERS = ['nodeName', 'nodeType', 'attributes', 'firstChild', 'nextSibling', 'parentNode', 'actualize', 'isSameNode',
    'getAttribute', 'getAttributeNS', 'hasAttribute', 'hasAttributeNS', 'setAttribute', 'setAttributeNS', 'removeAttribute',
    'removeAttributeNS', 'appendChild', 'insertBefore', 'removeChild', 'replaceChild'];

  function isScriptUrl(value) { return SCRIPT_URL_RE.test(value.replace(URL_JUNK_RE, '')); }

  function cut(s, max) {
    if (s.length <= max) return s;
    var c = s.charCodeAt(max - 1);
    return s.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max);
  }

  function pickPath(id, root, el) {
    var steps = [];
    for (var node = el; node && node !== root; node = nodeCall('parentElement', node)) {
      var n = 1;
      var tag = nodeCall('localName', node);
      for (var sib = nodeCall('previousElementSibling', node); sib; sib = nodeCall('previousElementSibling', sib)) {
        if (nodeCall('localName', sib) === tag) n++;
      }
      steps.push(tag + ':nth-of-type(' + n + ')');
    }
    steps.push('[data-section="' + id + '"]');
    return cut(steps.reverse().join(' > '), PICK_PATH_MAX);
  }

  function coord(v) {
    v = Number(v);
    if (!isFinite(v)) return 0;
    return Math.round(Math.max(-RECT_MAX, Math.min(RECT_MAX, v)) * 10) / 10 || 0;
  }

  function lastInk(s) {
    for (var i = s.length - 1; i >= 0; i--) if (!isTagSpace(s.charCodeAt(i))) return i;
    return -1;
  }

  function animatesHref(el) {
    var attrs = nodeCall('attributes', el);
    for (var k = 0; k < attrs.length; k++) {
      var a = attrs[k];
      if (asciiLower(a.name) === 'attributename' && HREF_NAME_RE.test(asciiLower(a.value.trim()))) return true;
    }
    return false;
  }

  function strip(root) {
    var bad = root.querySelectorAll(STRIP_SELECTOR);
    for (var i = 0; i < bad.length; i++) nodeCall('remove', bad[i]);
    var anims = root.querySelectorAll(ANIMATIONS);
    for (var m = 0; m < anims.length; m++) if (animatesHref(anims[m])) nodeCall('remove', anims[m]);
    var all = root.querySelectorAll('*');
    for (var j = 0; j < all.length; j++) {
      var el = all[j];
      var attrs = Array.prototype.slice.call(nodeCall('attributes', el));
      for (var k = 0; k < attrs.length; k++) {
        var name = asciiLower(attrs[k].name);
        if (name.slice(0, 2) === 'on' || name === 'form' || (URL_ATTRS.indexOf(name) !== -1 && isScriptUrl(attrs[k].value))) {
          nodeCall('removeAttributeNode', el, attrs[k]);
        }
      }
    }
  }

  function navigates(link) {
    var urls = [];
    if (nodeCall('hasAttribute', link, 'href')) urls.push(nodeCall('getAttribute', link, 'href'));
    if (nodeCall('hasAttribute', link, 'xlink:href')) urls.push(nodeCall('getAttribute', link, 'xlink:href'));
    var animated = link.href;
    if (animated && typeof animated === 'object' && typeof animated.animVal === 'string' && (urls.length || animated.animVal)) urls.push(animated.animVal);
    for (var i = 0; i < urls.length; i++) if (urls[i].length < 2 || urls[i].charAt(0) !== '#') return true;
    return false;
  }

  function boot(win) {
    var doc = win.document;
    var nonceMatch = NONCE_RE.exec(win.location.hash);
    var modeMatch = MODE_RE.exec(win.location.pathname);
    if (!nonceMatch || !modeMatch) return;
    var nonce = nonceMatch[1];
    var mode = modeMatch[1];

    var DOC_API = {};
    ['createElement', 'createElementNS', 'querySelector', 'querySelectorAll', 'createTreeWalker', 'createRange', 'head', 'body', 'documentElement',
      'addEventListener', 'readyState'].forEach(function (name) {
      DOC_API[name] = member(Object.getPrototypeOf(doc), name);
    });
    function docCall(name) {
      return DOC_API[name].apply(doc, Array.prototype.slice.call(arguments, 1));
    }
    NODE_MEMBERS.forEach(function (name) { NODE_API[name] = member(win.Element.prototype, name); });
    var MORPH_REAL = MORPH_MEMBERS.map(function (name) { return { name: name, desc: descriptorOf(win.Element.prototype, name) }; });

    var greeted = false;
    var kind = null;
    var canvas = null;
    // Why: The deck names its first slide before the parent listens, so the first hello says it again.
    var inView = null;
    var counts = new Map();

    function post(t, fields) {
      win.parent.postMessage(Object.assign({ ns: NS, v: VERSION, n: nonce, t: t }, fields), '*');
    }

    function fail(code, message) {
      post('err', { code: code, message: String(message).slice(0, ERR_MESSAGE_MAX) });
    }

    function layers() {
      var sum = 0;
      counts.forEach(function (c) { sum += c; });
      return sum;
    }

    function docRect(r) {
      return [coord(r.x + win.scrollX), coord(r.y + win.scrollY), coord(r.width), coord(r.height)];
    }

    var TAIL_FILTER = {
      acceptNode: function (node) {
        if (nodeCall('nodeType', node) === 1) {
          return NO_TAIL_TEXT.indexOf(nodeCall('localName', node)) !== -1 ? win.NodeFilter.FILTER_REJECT : win.NodeFilter.FILTER_SKIP;
        }
        return lastInk(node.data) === -1 ? win.NodeFilter.FILTER_SKIP : win.NodeFilter.FILTER_ACCEPT;
      },
    };

    function tailOf(root) {
      var text = docCall('createTreeWalker', root, win.NodeFilter.SHOW_ELEMENT | win.NodeFilter.SHOW_TEXT, TAIL_FILTER).lastChild();
      var holder = text ? nodeCall('parentElement', text) : null;
      if (text && win.Range && typeof win.Range.prototype.getBoundingClientRect === 'function') {
        var s = text.data;
        var end = lastInk(s) + 1;
        var start = end - 1;
        var lo = s.charCodeAt(start);
        if (start > 0 && lo >= 0xdc00 && lo <= 0xdfff) {
          var hi = s.charCodeAt(start - 1);
          if (hi >= 0xd800 && hi <= 0xdbff) start--;
        }
        var range = docCall('createRange');
        range.setStart(text, start);
        range.setEnd(text, end);
        var r = range.getBoundingClientRect();
        if (r.width > 0 || r.height > 0) {
          return { rect: docRect(r), tag: nodeCall('localName', holder), box: docRect(nodeCall('getBoundingClientRect', holder)), el: holder, isText: true };
        }
      }
      var el = root;
      for (var c = nodeCall('lastElementChild', el); c; c = nodeCall('lastElementChild', el)) {
        while (c && nodeCall('localName', c) === 'style') c = nodeCall('previousElementSibling', c);
        if (!c) break;
        el = c;
      }
      var rect = docRect(nodeCall('getBoundingClientRect', el));
      return { rect: rect, tag: nodeCall('localName', el), box: rect, el: holder || el, isText: !!text };
    }

    function marksOf(added) {
      var marks = [];
      for (var i = added.length - 1; i >= 0 && marks.length < MARKS_MAX; i--) {
        var el = added[i];
        var tag = nodeCall('localName', el);
        if (NO_MARK.indexOf(tag) !== -1) continue;
        marks.push({ rect: docRect(nodeCall('getBoundingClientRect', el)), tag: tag, kind: MEDIA.indexOf(tag) !== -1 ? 'media' : 'el' });
      }
      return marks.reverse();
    }

    function overflows(root, rect) {
      if (!canvas) return false;
      if (canvas.h) {
        return nodeCall('scrollWidth', root) > nodeCall('clientWidth', root) + 1
          || nodeCall('scrollHeight', root) > nodeCall('clientHeight', root) + 1;
      }
      return rect[0] + rect[2] > canvas.w + 1 || rect[0] < -1 || nodeCall('scrollWidth', root) > canvas.w + 1;
    }

    function postApplied(id, rev, added, root, marks) {
      var rect = docRect(nodeCall('getBoundingClientRect', root));
      var tail = tailOf(root);
      post('applied', { id: id, rev: rev, added: added, layers: layers(), rect: rect, tail: { rect: tail.rect, tag: tail.tag, box: tail.box },
        marks: marks, overflow: overflows(root, rect) });
      return tail;
    }

    function onFrame(fn) {
      return typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame(fn) : win.setTimeout(fn, 16);
    }

    function sectionPlaces() {
      var all = docCall('querySelectorAll', '[data-section],[data-worca-slot]');
      var n = all.length;
      var i, j, p, id, el;
      var at = new Map();
      var ids = [];
      var marked = [];
      for (i = 0; i < n; i++) {
        at.set(all[i], i);
        marked.push(nodeCall('hasAttribute', all[i], 'data-section'));
        ids.push(nodeCall('getAttribute', all[i], marked[i] ? 'data-section' : 'data-worca-slot'));
      }
      var above = new Map();
      var parent = [];
      for (i = 0; i < n; i++) {
        var walked = [];
        var a = nodeCall('parentElement', all[i]);
        while (a && !at.has(a) && !above.has(a)) {
          walked.push(a);
          a = nodeCall('parentElement', a);
        }
        p = !a ? -1 : at.has(a) ? at.get(a) : above.get(a);
        for (j = 0; j < walked.length; j++) above.set(walked[j], p);
        parent.push(p);
      }
      var applied = new Map();
      roots.forEach(function (root, rid) {
        var k = at.get(root);
        if (k !== undefined) applied.set(rid, k);
      });
      var guarded = new Set();
      if (plannedIds) {
        plannedIds.forEach(function (pid) { guarded.add(pid); });
      } else {
        for (i = 0; i < n; i++) if (!marked[i] && isSectionId(ids[i])) guarded.add(ids[i]);
        revs.forEach(function (_, key) { if (key.slice(0, 8) === 'section:') guarded.add(key.slice(8)); });
      }
      var shell = [docCall('documentElement'), docCall('head'), docCall('body')];
      var under = [];
      var first = new Map();
      var last = new Map();
      var firstAny = new Map();
      var lastAny = new Map();
      for (i = 0; i < n; i++) {
        p = parent[i];
        id = ids[i];
        var inside = p >= 0 && under[p];
        under.push(inside || (marked[i] && guarded.has(id) && shell.indexOf(all[i]) === -1));
        if (!guarded.has(id) || applied.has(id)) continue;
        if (!firstAny.has(id)) firstAny.set(id, i);
        lastAny.set(id, i);
        if (marked[i] && inside) continue;
        if (!first.has(id)) first.set(id, i);
        last.set(id, i);
      }
      firstAny.forEach(function (k, fid) {
        if (first.has(fid)) return;
        first.set(fid, k);
        last.set(fid, lastAny.get(fid));
      });
      applied.forEach(function (k, rid) { first.set(rid, k); last.set(rid, k); });
      var lastOf = [];
      var end = [];
      var low = [];
      for (i = 0; i < n; i++) {
        lastOf.push(Infinity);
        end.push(i);
        low.push(Infinity);
      }
      first.forEach(function (k, fid) { lastOf[k] = last.get(fid); });
      for (i = n - 1; i >= 0; i--) {
        p = parent[i];
        if (p < 0) continue;
        if (end[i] > end[p]) end[p] = end[i];
        low[p] = Math.min(low[p], low[i], lastOf[i]);
      }
      var inRoot = [];
      var isRoot = [];
      var rootAt = new Map();
      var slotAt = new Map();
      for (i = 0; i < n; i++) {
        p = parent[i];
        el = all[i];
        id = ids[i];
        inRoot.push(p >= 0 && (isRoot[p] || inRoot[p]));
        isRoot.push(!inRoot[i] && marked[i] && low[i] > end[i] && shell.indexOf(el) === -1);
        if (inRoot[i] || !isSectionId(id)) continue;
        if (isRoot[i]) {
          if (!rootAt.has(id)) rootAt.set(id, i);
        } else if (!marked[i] && !slotAt.has(id)) {
          slotAt.set(id, i);
        }
      }
      var places = [];
      for (i = 0; i < n; i++) {
        id = ids[i];
        j = applied.has(id) ? applied.get(id) : rootAt.has(id) ? rootAt.get(id) : slotAt.get(id);
        if (j === i) places.push({ id: id, el: all[i], root: marked[i] });
      }
      return places;
    }

    function placesById() {
      var byId = new Map();
      sectionPlaces().forEach(function (s) { byId.set(s.id, s); });
      return byId;
    }

    function sectionNodes() {
      return sectionPlaces().slice(0, MAX_SECTIONS);
    }

    var observer = null;
    var watching = false;
    var watched = new Map();

    function watch(id, el) {
      if (!observer) return;
      var prev = watched.get(id);
      if (prev === el) return;
      if (prev) observer.unobserve(prev);
      else if (watched.size >= MAX_SECTIONS) return;
      observer.observe(el);
      watched.set(id, el);
    }

    function unwatch(id) {
      var prev = watched.get(id);
      if (!observer || !prev) return;
      observer.unobserve(prev);
      watched.delete(id);
    }

    function startWatching() {
      if (watching) return;
      watching = true;
      if (typeof win.ResizeObserver !== 'function') return;
      observer = new win.ResizeObserver(onLayoutChange);
      observer.observe(docCall('documentElement'));
      sectionNodes().forEach(function (s) { watch(s.id, s.el); });
    }

    var rectsQueued = false;
    function requestRects() {
      startWatching();
      if (rectsQueued) return;
      onFrame(sendRects);
      rectsQueued = true;
    }

    function sendRects() {
      rectsQueued = false;
      attempt(function () {
        var sections = sectionNodes().map(function (s) { return { id: s.id, rect: docRect(nodeCall('getBoundingClientRect', s.el)) }; });
        post('rects', {
          scrollX: coord(win.scrollX), scrollY: coord(win.scrollY), vw: coord(win.innerWidth), vh: coord(win.innerHeight),
          docH: coord(docCall('documentElement').scrollHeight), sections: sections,
        });
      });
    }

    function onLayoutChange() { attempt(requestRects); }

    function sectionRoots() {
      return sectionPlaces().filter(function (s) { return s.root; });
    }

    function onHello(d) {
      if (d.mode !== mode) {
        fail('mode-mismatch', 'hello.mode is "' + d.mode + '" but this frame holds the ' + mode + ' doc');
        return;
      }
      kind = typeof d.kind === 'string' ? d.kind : null;
      canvas = canvasOf(d.canvas);
      if (!greeted) {
        greeted = true;
        var roots = sectionRoots();
        roots.forEach(function (r) { counts.set(r.id, 1 + nodeCall('querySelectorAll', r.el, '*').length); });
        roots.forEach(function (r) { attempt(function () { postApplied(r.id, 0, counts.get(r.id), r.el, []); }); });
        if (mode === 'run' && inView !== null) post('visible', { id: inView });
      }
      requestRects();
    }

    var revs = new Map();
    function isFresh(key, rev) {
      if (revs.has(key) && rev <= revs.get(key)) return false;
      revs.set(key, rev);
      return true;
    }

    function cssStyle(file) {
      var all = docCall('querySelectorAll', 'style[data-worca-css]');
      var before = null;
      for (var i = 0; i < all.length; i++) {
        var name = nodeCall('getAttribute', all[i], 'data-worca-css');
        if (name === file) return all[i];
        if (!before && (file === 'tokens' || (file === 'global' && name !== 'tokens'))) before = all[i];
      }
      var style = docCall('createElement', 'style');
      style.setAttribute('data-worca-css', file);
      if (before) nodeCall('insertBefore', nodeCall('parentNode', before), style, before);
      else docCall('head').appendChild(style);
      return style;
    }

    function writeCss(d) {
      cssStyle(d.file).textContent = d.final ? d.text : cutCss(d.text);
    }

    var roots = new Map();

    function placeOf(id) {
      var root = roots.get(id);
      if (root && nodeCall('isConnected', root)) return { id: id, el: root, root: true };
      return placesById().get(id) || null;
    }

    function nodeOf(id) {
      var place = placeOf(id);
      return place ? place.el : null;
    }

    var MORPH_SKIP_EQUAL = function (from, to) { return !nodeCall('isEqualNode', from, to); };
    var MORPH_KEY = function (node) { return node && nodeCall('nodeType', node) === 1 ? nodeCall('getAttribute', node, 'id') : undefined; };

    function formOverridden(tree, self) {
      var forms = Array.prototype.slice.call(nodeCall('querySelectorAll', tree, 'form'));
      if (self && nodeCall('localName', tree) === 'form') forms.push(tree);
      for (var i = 0; i < forms.length; i++) {
        for (var k = 0; k < MORPH_REAL.length; k++) {
          var desc = MORPH_REAL[k].desc;
          var real = !desc ? undefined : desc.get ? desc.get.call(forms[i]) : desc.value;
          if (forms[i][MORPH_REAL[k].name] !== real) return true;
        }
      }
      return false;
    }

    function putWhole(old, el) {
      var added = [el].concat(Array.prototype.slice.call(nodeCall('querySelectorAll', el, '*')));
      nodeCall('replaceWith', old, el);
      return added;
    }

    function parseSection(id, html, final) {
      var tpl = docCall('createElement', 'template');
      tpl.innerHTML = final ? html : safePrefix(html);
      strip(tpl.content);
      var next = tpl.content.firstElementChild;
      if (next) nodeCall('setAttribute', next, 'data-section', id);
      return next;
    }

    function applySection(id, html, final) {
      var next = parseSection(id, html, final);
      if (!next) return null;
      var added = [];
      var place = placeOf(id);
      if (!place) {
        fail('no-slot', 'section "' + id + '" has no root and no slot in this doc');
        return null;
      }
      var root = place.el;
      if (place.root) {
        if (typeof win.morphdom !== 'function') throw new Error('morphdom is not loaded in this doc');
        var ns = nodeCall('namespaceURI', next);
        var tag = nodeCall('localName', next);
        var sameTag = nodeCall('namespaceURI', root) === ns && nodeCall('localName', root) === tag;
        if (formOverridden(next, true) || formOverridden(root, sameTag)) {
          added = putWhole(root, next);
          root = next;
        } else {
          try {
            // Why: morphdom would call document.createElement here, which a section's markup can replace.
            if (!sameTag) {
              var swap = docCall('createElementNS', ns, tag);
              nodeCall('setAttribute', swap, 'data-section', id);
              for (var child; (child = nodeCall('firstChild', root));) nodeCall('appendChild', swap, child);
              nodeCall('replaceWith', root, swap);
              root = swap;
            }
            if (!sameTag && formOverridden(root, true)) {
              added = putWhole(root, next);
              root = next;
            } else {
              root = win.morphdom(root, next, {
                getNodeKey: MORPH_KEY,
                onBeforeElUpdated: MORPH_SKIP_EQUAL,
                onNodeAdded: function (node) { if (nodeCall('nodeType', node) === 1) added.push(node); },
              });
            }
          } catch {
            var whole = parseSection(id, html, final);
            added = putWhole(root, whole);
            root = whole;
          }
        }
      } else {
        added = putWhole(root, next);
        root = next;
      }
      roots.set(id, root);
      watch(id, root);
      counts.set(id, 1 + nodeCall('querySelectorAll', root, '*').length);
      return added;
    }

    function settle(applied) {
      if (reducedMotion() || typeof NODE_API.animate !== 'function') return;
      applied.forEach(function (a) {
        var mine = new Set(a.added);
        for (var i = 0, n = 0; i < a.added.length && n < SETTLE_MAX; i++) {
          var el = a.added[i];
          if (mine.has(nodeCall('parentNode', el))) continue;
          n++;
          nodeCall('animate', el, SETTLE_KEYFRAMES, { duration: SETTLE_MS, easing: 'ease-out' });
        }
      });
    }

    function reducedMotion() { return !!win.matchMedia?.(REDUCED_MOTION)?.matches; }

    var ghosts = new Map();

    function settleGhost(g) {
      if (g.anim && typeof g.anim.cancel === 'function') g.anim.cancel();
      if (nodeCall('isConnected', g.el)) nodeCall('animate', g.el, [GHOST_ON, GHOST_OFF], { id: GHOST_ID, duration: GHOST_SETTLE_MS, easing: 'ease-out' });
    }

    function ghost(id, tail, final) {
      if (reducedMotion() || typeof NODE_API.animate !== 'function') return;
      var cur = ghosts.get(id);
      if (tail.isText && (!cur || tail.el !== cur.el)) {
        if (cur) settleGhost(cur);
        cur = { el: tail.el, anim: nodeCall('animate', tail.el, [GHOST_ON, GHOST_ON], { id: GHOST_ID, duration: GHOST_HOLD_MS, fill: 'both' }) };
        ghosts.set(id, cur);
      }
      if (final && cur) {
        settleGhost(cur);
        ghosts.delete(id);
      }
    }

    var pending = new Map();
    var cooling = false;
    var finals = new Set();
    var finalsQueued = false;

    function flush(keys) {
      var css = [];
      var sections = [];
      keys.forEach(function (key) {
        var d = pending.get(key);
        if (!d) return;
        pending.delete(key);
        (d.t === 'css' ? css : sections).push(d);
      });
      var wrote = false;
      css.forEach(function (d) {
        if (attempt(function () { writeCss(d); return true; })) wrote = true;
      });
      var applied = [];
      sections.forEach(function (d) {
        var added = attempt(function () { return applySection(d.id, d.html, d.final); });
        if (added) applied.push({ d: d, added: added });
      });
      if (applied.length) attempt(function () { settle(applied); });
      var tails = [];
      applied.forEach(function (a) {
        var tail = attempt(function () { return postApplied(a.d.id, a.d.rev, a.added.length, roots.get(a.d.id), marksOf(a.added)); });
        if (tail) tails.push({ d: a.d, tail: tail });
      });
      if (mode === 'build') tails.forEach(function (t) { attempt(function () { ghost(t.d.id, t.tail, t.d.final); }); });
      attempt(requestRects);
      return wrote || applied.length > 0;
    }

    function flushAll() {
      return flush(Array.from(pending.keys()));
    }

    function onBeat() {
      if (!pending.size) {
        cooling = false;
        return;
      }
      flushAll();
      win.setTimeout(onBeat, BEAT_MS);
    }

    function onFinals() {
      finalsQueued = false;
      var keys = Array.from(finals);
      finals.clear();
      flush(keys);
    }

    function receive(key, d) {
      if (!isFresh(key, d.rev)) return;
      pending.set(key, d);
      if (!cooling) {
        if (flushAll() && !d.final) {
          cooling = true;
          win.setTimeout(onBeat, BEAT_MS);
        }
        return;
      }
      if (!d.final) return;
      finals.add(key);
      if (finalsQueued) return;
      finalsQueued = true;
      win.setTimeout(onFinals, 0);
    }

    function onCss(d) { receive('css:' + d.file, d); }
    function onSection(d) { receive('section:' + d.id, d); }

    var plannedIds = null;

    function sectionsMarker() {
      var walker = docCall('createTreeWalker', doc, win.NodeFilter.SHOW_COMMENT);
      for (var c; (c = walker.nextNode());) if (c.data === 'worca:sections') return c;
      return null;
    }

    function sizeSlot(slot, h) {
      if (typeof h !== 'number' || !isFinite(h)) return;
      var px = Math.min(EST_HEIGHT_MAX, Math.max(0, h)) + 'px';
      var style = member(Object.getPrototypeOf(slot), 'style').call(slot);
      if (style.minHeight !== px) style.minHeight = px;
    }

    function onPlan(d) {
      var ids = d.sections.map(function (s) { return s.id; });
      if (plannedIds) {
        var was = placesById();
        plannedIds.forEach(function (id) {
          if (ids.indexOf(id) !== -1) return;
          var gone = was.get(id);
          if (gone) nodeCall('remove', gone.el);
          unwatch(id);
          roots.delete(id);
          counts.delete(id);
        });
      }
      plannedIds = ids;
      var marker = sectionsMarker();
      var container = marker ? marker.parentNode : docCall('body');
      var nodes = placesById();
      function placed(id) {
        var place = nodes.get(id);
        return place && nodeCall('parentNode', place.el) === container ? place.el : null;
      }
      d.sections.forEach(function (s, i) {
        var place = nodes.get(s.id);
        if (place) {
          if (!place.root) sizeSlot(place.el, s.estHeight);
          return;
        }
        var slot = docCall('createElement', 'div');
        slot.setAttribute('data-worca-slot', s.id);
        sizeSlot(slot, s.estHeight);
        var after = null;
        var before = null;
        for (var j = i - 1; j >= 0 && !after; j--) after = placed(ids[j]);
        for (var k = i + 1; k < ids.length && !after && !before; k++) before = placed(ids[k]);
        if (after) nodeCall('insertBefore', container, slot, nodeCall('nextSibling', after));
        else if (before) nodeCall('insertBefore', container, slot, before);
        else if (marker) nodeCall('insertBefore', container, slot, marker);
        else docCall('body').appendChild(slot);
        nodes.set(s.id, { id: s.id, el: slot, root: false });
        watch(s.id, slot);
      });
      requestRects();
    }

    var picking = false;
    function onPick(d) { picking = d.on; }

    var tween = null;
    var jumpAgain = null;

    function jumpTo(y) { win.scrollTo({ top: y, behavior: 'instant' }); }

    function cancelFrame(id) {
      if (typeof win.requestAnimationFrame === 'function') {
        if (typeof win.cancelAnimationFrame === 'function') win.cancelAnimationFrame(id);
      } else {
        win.clearTimeout(id);
      }
    }

    function stopTween() {
      if (!tween) return;
      cancelFrame(tween.frame);
      win.clearTimeout(tween.timer);
      tween = null;
    }

    function tweenTo(y, ms) {
      var d = Math.min(ms, SCROLL_TWEEN_MAX_MS);
      var from = win.scrollY;
      var start = win.performance.now();
      var mine = { frame: 0, timer: 0 };
      function step() {
        if (tween !== mine) return;
        attempt(function () {
          var t = d > 0 ? Math.min(1, (win.performance.now() - start) / d) : 1;
          if (t >= 1) {
            stopTween();
            jumpTo(y);
            return;
          }
          jumpTo(from + (y - from) * (1 - Math.pow(1 - t, 3)));
          mine.frame = onFrame(step);
        });
      }
      tween = mine;
      mine.frame = onFrame(step);
      mine.timer = win.setTimeout(function () {
        if (tween !== mine) return;
        stopTween();
        attempt(function () { jumpTo(y); });
      }, d + SCROLL_LAND_SLACK_MS);
    }

    function onPerson() {
      stopTween();
      jumpAgain = null;
    }

    function onLoad() {
      if (jumpAgain === null) return;
      var y = jumpAgain;
      jumpAgain = null;
      attempt(function () { jumpTo(y); });
    }

    function onScroll(d) {
      stopTween();
      jumpAgain = null;
      if (isFiniteNumber(d.y)) {
        if (d.ms === undefined || d.behavior !== 'smooth' || reducedMotion()) {
          jumpTo(d.y);
          if (docCall('readyState') !== 'complete') jumpAgain = d.y;
        } else {
          tweenTo(d.y, d.ms);
        }
        return;
      }
      var el = nodeOf(d.id);
      var into = win.Element.prototype.scrollIntoView;
      if (!el || typeof into !== 'function') return;
      into.call(el, { behavior: SCROLL_BEHAVIORS.indexOf(d.behavior) !== -1 ? d.behavior : 'auto', block: 'start' });
    }

    function onGoto(d) {
      var stage = docCall('querySelector', 'deck-stage');
      if (stage && typeof stage.goTo === 'function') stage.goTo(d.index);
    }

    var presenting = false;

    function onSlideChange(e) {
      if (!presenting) {
        presenting = true;
        attempt(function () { win.postMessage({ __omelette_presenting: true }, '*'); });
      }
      attempt(function () {
        var slide = e.detail && e.detail.slide;
        var id = slide instanceof win.Element ? nodeCall('getAttribute', slide, 'data-section') : null;
        if (isSectionId(id)) {
          inView = id;
          post('visible', { id: id });
        }
      });
    }

    function onBoard(d) {
      var root = docCall('documentElement');
      var style = member(Object.getPrototypeOf(root), 'style').call(root);
      BOARD_VARS.forEach(function (v) { style.setProperty('--worca-board-' + v[1], d[v[0]] + v[2]); });
      attempt(requestRects);
    }

    function filmCall(name, args) {
      var F = win.F;
      if (F instanceof win.Node || typeof F?.[name] !== 'function') return;
      F[name].apply(F, args);
    }
    function onPlay() { filmCall('play', []); }
    function onPause() { filmCall('pause', []); }
    function onSeek(d) { filmCall('seek', [d.at]); }

    var lastAt = 0;
    var lastPlaying = false;
    function onFilmTime(e) {
      attempt(function () {
        var d = e.detail;
        if (!d || typeof d !== 'object') return;
        var t = d.t;
        var dur = d.dur;
        if (!isFiniteNumber(t) || !isFiniteNumber(dur) || dur < 0) return;
        var playing = d.playing === true;
        if (playing && lastPlaying && Math.abs(t - lastAt) < FILM_TIME_STEP) return;
        lastAt = t;
        lastPlaying = playing;
        post('time', { at: Math.min(dur, Math.max(0, t)), playing: playing, dur: dur });
      });
    }

    function onFilmScene(e) {
      attempt(function () {
        var id = e.detail && e.detail.id;
        if (isSectionId(id)) {
          inView = id;
          post('visible', { id: id });
        }
      });
    }

    function reportPick(el) {
      var root = nodeCall('closest', el, '[data-section]');
      var id = root && nodeCall('getAttribute', root, 'data-section');
      if (!isSectionId(id)) return;
      post('picked', {
        id: id, path: pickPath(id, root, el), tag: nodeCall('localName', el),
        text: cut((nodeCall('textContent', el) || '').replace(/\s+/g, ' ').trim(), PICK_TEXT_MAX),
        html: cut(nodeCall('outerHTML', el), PICK_HTML_MAX), rect: docRect(nodeCall('getBoundingClientRect', el)),
      });
    }

    function leaves(path) {
      for (var i = 0; i < path.length; i++) {
        var node = path[i];
        if (!(node instanceof win.Element)) continue;
        var name = nodeCall('localName', node);
        var ns = nodeCall('namespaceURI', node);
        if ((name === 'a' || name === 'area') && navigates(node)) return true;
        if ((name === 'use' && ns === SVG_NS) || (ns === MATHML_NS && nodeCall('hasAttribute', node, 'href'))) return true;
      }
      return false;
    }

    function onClick(e) {
      if (mode === 'build') {
        if (leaves(e.composedPath())) e.preventDefault();
        return;
      }
      if (!picking) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      var target = e.target;
      var el = target instanceof win.Element ? target : target instanceof win.Node ? nodeCall('parentElement', target) : null;
      if (el) attempt(function () { reportPick(el); });
    }

    function onZoomWheel(e) {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      post('zoom', { dy: e.deltaY, y: e.clientY });
    }

    var handlers = { hello: onHello, css: onCss, plan: onPlan, section: onSection, scroll: onScroll, pick: onPick, goto: onGoto,
      board: onBoard, play: onPlay, pause: onPause, seek: onSeek };

    function attempt(fn) {
      try {
        return fn();
      } catch (x) {
        fail('apply-failed', x && typeof x.message === 'string' ? x.message : 'apply failed');
        return null;
      }
    }

    function onMessage(e) {
      if (e.source !== win.parent) return;
      var d = e.data;
      if (!d || typeof d !== 'object' || d.ns !== NS || d.v !== VERSION || d.n !== nonce) return;
      if (PARENT_TYPES.indexOf(d.t) === -1 || IGNORED[mode].indexOf(d.t) !== -1) return;
      var problem = bodyProblem(d);
      if (problem) {
        fail('bad-message', problem);
        return;
      }
      var handler = handlers[d.t];
      if (handler) attempt(function () { handler(d); });
    }

    function ready() {
      post('ready', { mode: mode, vw: win.innerWidth, vh: win.innerHeight, dpr: win.devicePixelRatio });
    }

    var loadedSent = false;
    function loaded(e) {
      if (loadedSent || (e && e.isTrusted === false)) return;
      loadedSent = true;
      post('loaded', { mode: mode });
    }

    win.addEventListener('message', onMessage);
    win.addEventListener('click', onClick, true);
    if (mode === 'build') win.addEventListener('auxclick', onClick, true);
    if (mode === 'run') docCall('addEventListener', 'slidechange', onSlideChange, true);
    if (mode === 'run') docCall('addEventListener', 'filmtime', onFilmTime, true);
    if (mode === 'run') docCall('addEventListener', 'filmscene', onFilmScene, true);
    docCall('addEventListener', 'scroll', onLayoutChange, true);
    win.addEventListener('resize', onLayoutChange);
    PERSON_EVENTS.forEach(function (name) { docCall('addEventListener', name, onPerson, { capture: true, passive: true }); });
    win.addEventListener('load', onLoad);
    win.addEventListener('load', loaded);
    if (mode === 'build') docCall('addEventListener', 'wheel', onZoomWheel, { capture: true, passive: false });
    if (docCall('readyState') === 'loading') docCall('addEventListener', 'DOMContentLoaded', ready);
    else ready();
    if (docCall('readyState') === 'complete') loaded();
  }

  if (typeof module === 'object' && module !== null && typeof window === 'undefined') module.exports = { safePrefix: safePrefix, cutCss: cutCss };
  else if (typeof window === 'object') boot(window);
})();
