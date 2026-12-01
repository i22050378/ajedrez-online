// Pruebas automáticas de las reglas del ajedrez.
// Se corren con:  npm test
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Ajedrez, FEN_INICIAL, _interno } = require('../public/reglas.js');

// "Perft" cuenta todas las partidas posibles hasta cierta profundidad.
// Los números correctos son conocidos (wiki de programación de ajedrez), así que
// si el conteo coincide, la generación de movimientos está bien, incluyendo
// enroques, capturas al paso, coronaciones y clavadas.
const POSICIONES_PERFT = [
  { nombre: 'inicial', fen: FEN_INICIAL, conteos: [20, 400, 8902, 197281] },
  { nombre: 'kiwipete', fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', conteos: [48, 2039, 97862] },
  { nombre: 'posición 3', fen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', conteos: [14, 191, 2812, 43238, 674624] },
  { nombre: 'posición 4', fen: 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', conteos: [6, 264, 9467, 422333] },
  { nombre: 'posición 4 espejo', fen: 'r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1', conteos: [6, 264, 9467, 422333] },
  { nombre: 'posición 5', fen: 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', conteos: [44, 1486, 62379] },
  { nombre: 'posición 6', fen: 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', conteos: [46, 2079, 89890] },
];

for (const pos of POSICIONES_PERFT) {
  test('perft ' + pos.nombre, () => {
    const estado = _interno.leerFEN(pos.fen);
    pos.conteos.forEach((esperado, k) => {
      assert.equal(_interno.perft(estado, k + 1), esperado, 'profundidad ' + (k + 1));
    });
  });
}

const sanes = (juego) => juego.movimientos({ conSan: true }).map((m) => m.san).sort();
const jugar = (juego, lista) => {
  for (const san of lista) {
    const m = juego.movimientos({ conSan: true }).find((x) => x.san === san);
    assert.ok(m, 'la jugada ' + san + ' debería ser legal');
    juego.mover(m);
  }
};

test('FEN inicial y después de 1.e4 (sin casilla al paso si nadie puede capturar)', () => {
  const j = new Ajedrez();
  assert.equal(j.fen(), FEN_INICIAL);
  j.mover({ desde: 'e2', hasta: 'e4' });
  assert.equal(j.fen(), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
});

test('captura al paso disponible y bien escrita en el FEN', () => {
  const j = new Ajedrez();
  jugar(j, ['e4', 'Nf6', 'e5', 'd5']);
  assert.equal(j.fen(), 'rnbqkb1r/ppp1pppp/5n2/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3');
  const r = j.mover({ desde: 'e5', hasta: 'd6' });
  assert.equal(r.san, 'exd6');
  assert.equal(r.especial, 'alPaso');
  assert.equal(j.pieza('d5'), null, 'el peón capturado al paso desaparece');
});

test('captura al paso prohibida si deja al rey en jaque (clavada horizontal)', () => {
  const j = new Ajedrez('8/8/8/K2pP2r/8/8/8/7k w - d6 0 1');
  const desdeE5 = j.movimientos({ casilla: 'e5' }).map((m) => m.hasta);
  assert.deepEqual(desdeE5, ['e6']);
  assert.ok(j.fen().includes(' w - - '), 'no se escribe casilla al paso imposible');
});

test('enroques: no a través de casillas atacadas', () => {
  assert.deepEqual(sanes(new Ajedrez('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1')).filter((s) => s.startsWith('O')), ['O-O', 'O-O-O']);
  // f1 atacada: no hay enroque corto
  assert.deepEqual(sanes(new Ajedrez('4kr2/8/8/8/8/8/8/R3K2R w KQ - 0 1')).filter((s) => s.startsWith('O')), ['O-O-O']);
  // b1 atacada: el enroque largo SÍ se permite (el rey no pasa por b1)
  assert.deepEqual(sanes(new Ajedrez('1r2k3/8/8/8/8/8/8/R3K2R w KQ - 0 1')).filter((s) => s.startsWith('O')), ['O-O', 'O-O-O']);
  // d1 atacada: no hay enroque largo
  assert.deepEqual(sanes(new Ajedrez('3rk3/8/8/8/8/8/8/R3K2R w KQ - 0 1')).filter((s) => s.startsWith('O')), ['O-O']);
  // rey en jaque: ningún enroque
  assert.deepEqual(sanes(new Ajedrez('2k5/4r3/8/8/8/8/8/R3K2R w KQ - 0 1')).filter((s) => s.startsWith('O')), []);
});

test('el enroque mueve la torre y quita los derechos', () => {
  const j = new Ajedrez('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  j.mover({ desde: 'e1', hasta: 'g1' });
  assert.equal(j.pieza('f1'), 'R');
  assert.equal(j.pieza('h1'), null);
  j.mover({ desde: 'e8', hasta: 'c8' });
  assert.equal(j.pieza('d8'), 'r');
  assert.equal(j.pieza('a8'), null);
  assert.equal(j.fen(), '2kr3r/8/8/8/8/8/8/R4RK1 w - - 2 2');
});

test('capturar una torre en su esquina quita ese derecho de enroque', () => {
  const j = new Ajedrez('r3k2r/8/8/8/8/8/6b1/R3K2R b KQkq - 0 1');
  j.mover({ desde: 'g2', hasta: 'h1' });
  assert.ok(j.fen().includes(' w Qkq '));
});

test('coronación: notación, captura, jaque y pieza por defecto', () => {
  const j = new Ajedrez('3r3k/4P3/8/8/8/8/8/4K3 w - - 0 1');
  const lista = sanes(j).filter((s) => s.includes('='));
  assert.deepEqual(lista, ['e8=B', 'e8=N', 'e8=Q+', 'e8=R+', 'exd8=B', 'exd8=N', 'exd8=Q+', 'exd8=R+']);
  const r = new Ajedrez('3r3k/4P3/8/8/8/8/8/4K3 w - - 0 1').mover({ desde: 'e7', hasta: 'e8' });
  assert.equal(r.san, 'e8=Q+', 'si no se indica, corona dama');
  const r2 = new Ajedrez('3r3k/4P3/8/8/8/8/8/4K3 w - - 0 1').mover({ desde: 'e7', hasta: 'd8', coronacion: 'n' });
  assert.equal(r2.san, 'exd8=N');
});

test('aclaración cuando dos piezas iguales pueden ir a la misma casilla', () => {
  const caballos = sanes(new Ajedrez('4k3/8/8/8/8/8/8/1N2KN2 w - - 0 1'));
  assert.ok(caballos.includes('Nbd2') && caballos.includes('Nfd2'));
  const torres = sanes(new Ajedrez('4k3/8/8/R7/8/8/8/R3K3 w - - 0 1'));
  assert.ok(torres.includes('R1a3') && torres.includes('R5a3'));
  const damas = sanes(new Ajedrez('4k3/8/8/8/8/Q7/8/Q1Q1K3 w - - 0 1'));
  assert.ok(damas.includes('Qa1b2'), 'tres damas: se escribe la casilla completa');
});

test('jaque mate del pastor tonto', () => {
  const j = new Ajedrez();
  jugar(j, ['f3', 'e5', 'g4', 'Qh4#']);
  assert.ok(j.esJaqueMate());
  assert.deepEqual(j.resultado(), { tipo: 'jaquemate', ganador: 'b' });
  assert.deepEqual(j.historial(), ['f3', 'e5', 'g4', 'Qh4#']);
});

test('rey ahogado', () => {
  const j = new Ajedrez('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  assert.ok(j.esAhogado());
  assert.deepEqual(j.resultado(), { tipo: 'ahogado', ganador: null });
});

test('material insuficiente', () => {
  const insuficiente = (fen) => new Ajedrez(fen).esMaterialInsuficiente();
  assert.equal(insuficiente('8/8/8/8/8/8/8/K6k w - - 0 1'), true); // rey contra rey
  assert.equal(insuficiente('8/8/8/8/8/8/8/KB5k w - - 0 1'), true); // rey y alfil
  assert.equal(insuficiente('8/8/8/8/8/8/8/KN5k w - - 0 1'), true); // rey y caballo
  assert.equal(insuficiente('8/8/8/8/8/8/2b5/KB5k w - - 0 1'), true); // alfiles en casillas del mismo color (b1 y c2)
  assert.equal(insuficiente('8/8/8/8/8/b7/8/KB5k w - - 0 1'), false); // alfiles en casillas de distinto color (b1 y a3)
  assert.equal(insuficiente('8/8/8/8/8/8/8/KNN4k w - - 0 1'), false); // dos caballos
  assert.equal(insuficiente('8/8/8/8/8/8/P7/K6k w - - 0 1'), false); // un peón
  assert.equal(insuficiente('8/8/8/8/8/7k/8/KR6 w - - 0 1'), false); // una torre
});

test('triple repetición', () => {
  const j = new Ajedrez();
  jugar(j, ['Nf3', 'Nf6', 'Ng1', 'Ng8']);
  assert.equal(j.esTriplicacion(), false);
  jugar(j, ['Nf3', 'Nf6', 'Ng1', 'Ng8']);
  assert.equal(j.esTriplicacion(), true);
  assert.deepEqual(j.resultado(), { tipo: 'repeticion', ganador: null });
});

test('regla de los 50 movimientos', () => {
  const j = new Ajedrez('8/8/8/8/8/7k/8/KR6 w - - 99 80');
  assert.equal(j.resultado(), null);
  j.mover({ desde: 'b1', hasta: 'b2' });
  assert.deepEqual(j.resultado(), { tipo: 'cincuenta', ganador: null });
});

test('jugadas ilegales o mal escritas devuelven null', () => {
  const j = new Ajedrez();
  assert.equal(j.mover({ desde: 'e2', hasta: 'e5' }), null);
  assert.equal(j.mover({ desde: 'e7', hasta: 'e5' }), null, 'no es el turno de las negras');
  assert.equal(j.mover({ desde: 'z9', hasta: 'e4' }), null);
  assert.equal(j.mover(null), null);
  assert.equal(j.mover('e4'), null);
  assert.equal(j.historial().length, 0);
});

test('FEN inválidos se rechazan', () => {
  assert.throws(() => new Ajedrez('esto no es un FEN'));
  assert.throws(() => new Ajedrez('8/8/8/8/8/8/8/8 w - - 0 1'), /rey/);
  assert.throws(() => new Ajedrez('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1'));
  assert.throws(() => new Ajedrez('k7/8/8/8/8/8/8/K6r b - - 0 1'), /jaque/);
});

test('partida aleatoria larga: el historial UCI reproduce exactamente la misma posición', () => {
  let semilla = 12345;
  const azar = () => ((semilla = (semilla * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let partida = 0; partida < 30; partida++) {
    const j = new Ajedrez();
    while (!j.terminado() && j.historial().length < 300) {
      const movs = j.movimientos();
      j.mover(movs[Math.floor(azar() * movs.length)]);
    }
    const copia = new Ajedrez();
    for (const uci of j.historialUCI()) {
      const r = copia.mover({ desde: uci.slice(0, 2), hasta: uci.slice(2, 4), coronacion: uci[4] });
      assert.ok(r);
    }
    assert.equal(copia.fen(), j.fen());
    assert.deepEqual(copia.historial(), j.historial());
  }
});
