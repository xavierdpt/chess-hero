/* Chess Hero (task-chess-hero.md): a chess game told in the second person.
 *
 * build.py writes, from chess-hero.db, one file per side the reader plays and position described, p/<side>/<id>.json
 * (id: the first 16 hex digits of the SHA-256 of the FEN), holding all a page at that position shows: the
 * description (position), the effects of some moves from it (effects[san]) and what says too much about them
 * (hints[san]), the comments on the moves arriving there (arrivals[fenBefore][san]), the moves from it that lead to
 * a page (covered), and, where the reader's opponent is to move, Stockfish's depth-25 pick (pick). A FEN is the
 * database's form: its first four fields. A position without a file is not covered.
 *
 * A page is the side read for and the line played from the start, in the URL: #white/e4_e5_Nf3, the moves in SAN
 * without + or #. Its text is the comment on the last move and the description of the position; the start has the
 * description alone. A move leads to a page when both are written (it is "covered"); any other legal move is
 * answered with "not covered yet", and the reader stays where they were.
 *
 * The reader plays every move, their opponent's too; on the opponent's turn they can take Stockfish's pick
 * instead. The covered moves are for the reader to find: on request, a piece with no covered move is marked red,
 * and once a piece is picked up, the squares it can go to without a page are red. The hints too are shown only on
 * request, each after its move's effect.
 *
 * The rules come from chess.js (chess.js, beside this file).
 */
(function (root) {
  'use strict';

  var FILES = 'abcdefgh';
  var SIDES = ['white', 'black'];
  var START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  var STORE_COVERED = 'chesshero.covered';
  var STORE_HINTS = 'chesshero.hints';
  var VERSION = 2;

  /* ---- squares, positions and moves ---- */

  // 'e4' as 28: a1 = 0, h8 = 63.
  function squareIndex(name) { return (name.charCodeAt(0) - 97) + 8 * (Number(name[1]) - 1); }

  // The database's form of chess.js's FEN: no move counters. chess.js, like the database, gives the en passant
  // square only when a capture is legal, so the two agree.
  function key(fen) { return fen.split(' ').slice(0, 4).join(' '); }

  // A move as the URL writes it: SAN without check or mate marks, which a # would end.
  function urlSan(san) { return san.replace(/[+#]+$/, ''); }

  // The legal moves, with their squares as indexes.
  function legalMoves(chess) {
    return chess.moves({ verbose: true }).map(function (move) {
      return { san: move.san, from: squareIndex(move.from), to: squareIndex(move.to), promo: move.promotion || null };
    });
  }

  // The board as sixty-four letters, a1 first, ' ' for an empty square.
  function boardOf(chess) {
    var squares = new Array(64).fill(' ');
    chess.board().forEach(function (row) {
      row.forEach(function (cell) {
        if (cell) squares[squareIndex(cell.square)] = cell.color === 'w' ? cell.type.toUpperCase() : cell.type;
      });
    });
    return squares;
  }

  /* ---- the address ---- */

  // '#white/e4_e5' as { side: 'white', line: ['e4', 'e5'] }; null for the home page or an address that is not one.
  function parseHash(hash) {
    var text = decodeURIComponent((hash || '').replace(/^#/, ''));
    var parts = text.split('/');
    if (SIDES.indexOf(parts[0]) < 0) return null;
    var line = parts.length > 1 && parts[1] ? parts[1].split('_').filter(Boolean) : [];
    return { side: parts[0], line: line };
  }

  function hashOf(side, line) {
    return '#' + side + (line.length ? '/' + line.map(urlSan).join('_') : '');
  }

  // Plays line from the start: the game, the position before the last move, the last move as chess.js names it,
  // and its squares; error is the first move that does not play.
  function replay(Chess, line) {
    var chess = new Chess(START);
    var before = null, last = null;
    for (var i = 0; i < line.length; i++) {
      var fen = chess.fen();
      var move;
      try { move = chess.move(line[i]); } catch (error) { move = null; }
      if (!move) return { chess: chess, error: { ply: i, san: line[i] } };
      before = fen;
      last = { san: move.san, from: squareIndex(move.from), to: squareIndex(move.to) };
    }
    return { chess: chess, before: before, last: last, error: null };
  }

  /* ---- the text ---- */

  // The name of a position's file: the first 16 hex digits of the SHA-256 of its FEN, as build.py names it.
  // subtle is the Web Crypto digest's owner (crypto.subtle in a browser).
  function fileId(subtle, fen) {
    return subtle.digest('SHA-256', new TextEncoder().encode(key(fen))).then(function (digest) {
      return Array.prototype.map.call(new Uint8Array(digest).slice(0, 8), function (b) {
        return (b < 16 ? '0' : '') + b.toString(16);
      }).join('');
    });
  }

  function filePath(side, id) { return 'p/' + side + '/' + id + '.json'; }

  // The page of the game replayed, from its position's file (null when there is none), or why there is none:
  // 'invalid' for a line that does not play, 'uncovered' for a page not written (no description, or a last move
  // without its comment).
  function pageOf(file, side, game) {
    if (game.error) return { kind: 'invalid', error: game.error };
    if (!file || file.position === undefined) return { kind: 'uncovered' };
    var comment = null;
    if (game.last) {
      var arrivals = (file.arrivals || {})[key(game.before)] || {};
      comment = arrivals[game.last.san];
      if (comment === undefined) return { kind: 'uncovered' };
    }
    var fen = game.chess.fen();
    var yours = (fen.split(' ')[1] === 'w') === (side === 'white');
    return {
      kind: 'page', comment: comment, position: file.position, yours: yours,
      effects: file.effects || {}, hints: file.hints || {}, pick: yours ? null : file.pick || null
    };
  }

  // The covered moves among moves, by SAN: those the file lists.
  function coveredMoves(file, moves) {
    var listed = {}, covered = {};
    ((file && file.covered) || []).forEach(function (san) { listed[san] = true; });
    moves.forEach(function (move) { if (listed[move.san]) covered[move.san] = true; });
    return covered;
  }

  // The squares to mark red when the covered moves are shown: every piece with a legal move and none covered, and,
  // once a piece is picked up (origin), the squares it can go to without a page.
  function redSquares(moves, covered, origin) {
    var pieces = {}, red = {};
    moves.forEach(function (move) {
      if (!(move.from in pieces)) pieces[move.from] = false;
      if (covered[move.san]) pieces[move.from] = true;
    });
    Object.keys(pieces).forEach(function (from) { if (!pieces[from]) red[from] = true; });
    if (origin !== null && origin !== undefined) {
      var to = {};
      moves.forEach(function (move) {
        if (move.from !== origin) return;
        if (!(move.to in to)) to[move.to] = false;
        if (covered[move.san]) to[move.to] = true;
      });
      Object.keys(to).forEach(function (square) { if (!to[square]) red[square] = true; });
    }
    return red;
  }

  function escape(text) {
    return String(text).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  // A text as paragraphs, split on blank lines, its [links] set as moves.
  function paragraphs(text) {
    return String(text).split(/\n\s*\n/).map(function (p) { return p.trim(); }).filter(Boolean).map(function (p) {
      return '<p>' + escape(p).replace(/\[([^\[\]]+)\]/g, '<span class="san">$1</span>') + '</p>';
    }).join('');
  }

  // The moves with a text, and their text: the effect, then, when hints are shown, the hint. A move with a hint
  // and no effect is listed only then.
  function effectsHtml(effects, hints, showHints) {
    var sans = Object.keys(effects);
    if (showHints) Object.keys(hints).forEach(function (san) { if (!(san in effects)) sans.push(san); });
    if (!sans.length) return '';
    sans.sort();
    return '<dl class="effects">' + sans.map(function (san) {
      return '<dt class="san">' + escape(san) + '</dt><dd>' + (san in effects ? paragraphs(effects[san]) : '') +
        (showHints && san in hints ? '<div class="hint">' + paragraphs(hints[san]) + '</div>' : '') + '</dd>';
    }).join('') + '</dl>';
  }

  var api = {
    squareIndex: squareIndex, key: key, urlSan: urlSan, legalMoves: legalMoves, boardOf: boardOf,
    parseHash: parseHash, hashOf: hashOf, replay: replay, fileId: fileId, filePath: filePath, pageOf: pageOf,
    coveredMoves: coveredMoves, redSquares: redSquares, paragraphs: paragraphs, effectsHtml: effectsHtml,
    START: START, VERSION: VERSION
  };
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }

  /* ---- the page ---- */

  var Chess = root.Chess;
  var el = {}, files = {}, showing = 0;
  var side = null, line = [], game = null, page = null, moves = [], covered = {}, board = [], squares = [];
  var origin = null, showCovered = false, showHints = false;

  function stored(name, fallback) {
    try {
      var value = localStorage.getItem(name);
      return value === null ? fallback : JSON.parse(value);
    } catch (error) { return fallback; }
  }

  function store(name, value) {
    try { localStorage.setItem(name, JSON.stringify(value)); } catch (error) { /* a private window */ }
  }

  function $(id) { return document.getElementById(id); }

  function drawBoard(flipped) {
    el.board.textContent = '';
    var cells = new Array(64);
    for (var row = 0; row < 9; row++) {
      for (var col = 0; col < 9; col++) {
        var cell = document.createElement('div');
        if (col === 0 || row === 8) {
          cell.className = 'co';
          if (col > 0) cell.textContent = flipped ? FILES[8 - col] : FILES[col - 1];
          else if (row < 8) cell.textContent = String(flipped ? row + 1 : 8 - row);
        } else {
          var file = flipped ? 8 - col : col - 1;
          var rank = flipped ? row : 7 - row;
          var index = rank * 8 + file;
          cell.dataset.sq = String(index);
          cells[index] = cell;
        }
        el.board.appendChild(cell);
      }
    }
    return cells;
  }

  function paint() {
    var dest = {}, pick = {};
    moves.forEach(function (move) {
      pick[move.from] = true;
      if (move.from === origin) dest[move.to] = true;
    });
    var red = showCovered ? redSquares(moves, covered, origin) : {};
    var last = game && game.last;
    for (var i = 0; i < 64; i++) {
      var piece = board[i];
      squares[i].className = 'sq ' + ((Math.floor(i / 8) + (i % 8)) % 2 ? 'lt' : 'dk') +
        (piece === ' ' ? '' : ' pc-' + (piece === piece.toUpperCase() ? 'w' : 'b') + piece.toUpperCase()) +
        (last && last.from === i ? ' from' : '') +
        (last && last.to === i ? ' to' : '') +
        (origin === i ? ' origin' : '') +
        (dest[i] ? ' dest' + (piece === ' ' ? '' : ' occupied') : '') +
        (pick[i] ? ' pick' : '') +
        (red[i] ? ' red' : '');
    }
  }

  function say(html, kind) {
    el.notice.className = 'notice' + (kind ? ' ' + kind : '');
    el.notice.innerHTML = html || '';
    el.notice.hidden = !html;
  }

  /* ---- promotion: four moves on the same two squares, so the click is asked which ---- */

  function closePromotion() {
    var open = el.board.querySelector('.promo');
    if (open) open.remove();
  }

  function askPromotion(choices) {
    closePromotion();
    var box = document.createElement('div');
    box.className = 'promo';
    var target = squares[choices[0].to];
    var above = target.offsetTop + target.offsetHeight * 4 <= el.board.clientHeight;
    box.style.left = target.offsetLeft + 'px';
    if (above) {
      box.style.top = target.offsetTop + 'px';
    } else {
      box.style.bottom = (el.board.clientHeight - target.offsetTop - target.offsetHeight) + 'px';
      box.style.flexDirection = 'column-reverse';
    }
    var white = game.chess.turn() === 'w';
    choices.forEach(function (move) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'pc-' + (white ? 'w' : 'b') + move.promo.toUpperCase();
      button.title = move.san;
      button.setAttribute('aria-label', move.san);
      button.addEventListener('click', function (event) {
        event.stopPropagation();
        closePromotion();
        play(move.san);
      });
      box.appendChild(button);
    });
    el.board.appendChild(box);
  }

  function onBoardClick(event) {
    var target = event.target.closest('.sq');
    if (!target || !moves.length) return;
    closePromotion();
    var index = Number(target.dataset.sq);
    var chosen = origin === null ? [] : moves.filter(function (move) {
      return move.from === origin && move.to === index;
    });
    if (chosen.length > 1 && chosen[0].promo) { askPromotion(chosen); return; }
    if (chosen.length) { play(chosen[0].san); return; }
    origin = moves.some(function (move) { return move.from === index; }) ? index : null;
    paint();
  }

  // A move from this page: to its page when it has one, otherwise said and stayed.
  function play(san) {
    origin = null;
    if (covered[san]) {
      location.hash = hashOf(side, line.concat([san]));
      return;
    }
    say('<b>' + escape(san) + '</b>: this position is not covered yet. Try another move.', 'uncovered');
    paint();
  }

  /* ---- the pages ---- */

  function showHome() {
    el.home.hidden = false;
    el.game.hidden = true;
    document.title = 'Chess Hero';
  }

  // The file of side's page at fen, fetched once; null when there is none.
  function fileOf(side, fen) {
    var name = side + ' ' + key(fen);
    if (!files[name]) {
      files[name] = fileId(root.crypto.subtle, fen).then(function (id) {
        return fetch(filePath(side, id));
      }).then(function (response) {
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(filePath(side, '…') + ': ' + response.status);
        return response.json();
      }).then(function (file) {
        if (file && file.v !== VERSION) throw new Error('the pages were published in another version: reload');
        return file;
      });
      files[name].catch(function () { delete files[name]; });
    }
    return files[name];
  }

  function showPage() {
    var shown = ++showing;
    el.home.hidden = true;
    el.game.hidden = false;
    origin = null;
    closePromotion();
    say('');
    game = replay(Chess, line);
    (game.error ? Promise.resolve(null) : fileOf(side, game.chess.fen())).then(function (file) {
      if (shown === showing) render(file);
    }).catch(function (error) {
      if (shown === showing) say('This page could not be read: ' + escape(error.message), 'uncovered');
    });
  }

  function render(file) {
    page = pageOf(file, side, game);
    var played = line.length ? line.length + (line.length === 1 ? ' move' : ' moves') : 'the start';
    document.title = 'Chess Hero · ' + (side === 'white' ? 'White' : 'Black') + ', ' + played;
    el.side.textContent = 'You are ' + (side === 'white' ? 'White' : 'Black');
    el.side.className = 'side ' + side;
    el.line.textContent = game.error ? '' : moveList(game.chess);
    el.back.disabled = !line.length;

    board = boardOf(game.chess);
    squares = drawBoard(side === 'black');
    if (page.kind === 'invalid') {
      el.text.innerHTML = '<p>This address does not name a game: move ' + (page.error.ply + 1) + ', <span class="san">' +
        escape(page.error.san) + '</span>, cannot be played.</p>';
      moves = [];
    } else if (page.kind === 'uncovered') {
      el.text.innerHTML = '<p>This position is not covered yet.</p>';
      moves = [];
    } else {
      writeText();
      moves = legalMoves(game.chess);
    }
    covered = page.kind === 'page' ? coveredMoves(file, moves) : {};
    el.turn.textContent = page.kind !== 'page' ? '' : !moves.length ? 'The game is over.'
      : page.yours ? 'Your move.' : 'Your opponent\'s move: play it for them, or let Stockfish choose.';
    el.pick.hidden = !(page.kind === 'page' && !page.yours && page.pick && moves.length);
    paint();
  }

  function moveList(chess) {
    return chess.history().map(function (san, i) {
      return (i % 2 ? '' : (i / 2 + 1) + '. ') + san;
    }).join(' ');
  }

  function writeText() {
    el.text.innerHTML = (page.comment ? '<div class="comment">' + paragraphs(page.comment) + '</div>' : '') +
      '<div class="position">' + paragraphs(page.position) + '</div>' +
      effectsHtml(page.effects, page.hints, showHints);
  }

  function route() {
    var address = parseHash(location.hash);
    if (!address) { showHome(); return; }
    side = address.side;
    line = address.line;
    showPage();
  }

  function start() {
    el = {
      home: $('home'), game: $('game'), board: $('board'), text: $('text'), notice: $('notice'), side: $('side'),
      line: $('line'), turn: $('turn'), pick: $('pick'), back: $('back'), covered: $('covered'), hints: $('hints')
    };
    showCovered = !!stored(STORE_COVERED, false);
    el.covered.checked = showCovered;
    showHints = !!stored(STORE_HINTS, false);
    el.hints.checked = showHints;
    el.board.addEventListener('click', onBoardClick);
    el.pick.addEventListener('click', function () { if (page && page.pick) play(page.pick); });
    el.back.addEventListener('click', function () { location.hash = hashOf(side, line.slice(0, -1)); });
    el.covered.addEventListener('change', function () {
      showCovered = el.covered.checked;
      store(STORE_COVERED, showCovered);
      paint();
    });
    el.hints.addEventListener('change', function () {
      showHints = el.hints.checked;
      store(STORE_HINTS, showHints);
      if (page && page.kind === 'page') writeText();
    });
    window.addEventListener('hashchange', route);
    route();
  }

  start();
})(this);
