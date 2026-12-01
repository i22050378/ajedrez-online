/*
 * reglas.js — Reglas completas del ajedrez.
 *
 * Este archivo lo usan los DOS lados:
 *   - El navegador, para mostrar a qué casillas se puede mover cada pieza.
 *   - El servidor (el "árbitro"), que es quien decide si una jugada vale.
 *
 * Así las reglas son exactamente las mismas en los dos lados.
 *
 * Cómo se guarda el tablero:
 *   Un arreglo de 64 casillas. El índice 0 es a8 (arriba a la izquierda,
 *   viendo desde las blancas) y el 63 es h1 (abajo a la derecha).
 *   Cada casilla tiene una letra, igual que en la notación FEN, o null si está vacía:
 *     Mayúsculas = blancas:  P peón, N caballo, B alfil, R torre, Q dama, K rey
 *     Minúsculas = negras:   p, n, b, r, q, k
 */
(function (raiz, fabrica) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = fabrica(); // Node.js (servidor)
  } else {
    raiz.Reglas = fabrica(); // Navegador: queda disponible como window.Reglas
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FEN_INICIAL = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const BLANCAS = 'w';
  const NEGRAS = 'b';
  const COLUMNAS = 'abcdefgh';

  // ------------------------------------------------------------------
  // Utilidades de casillas
  // ------------------------------------------------------------------
  const fila = (i) => i >> 3; // 0 = fila 8 ... 7 = fila 1
  const columna = (i) => i & 7; // 0 = columna a ... 7 = columna h
  const indice = (f, c) => f * 8 + c;
  const dentro = (f, c) => f >= 0 && f < 8 && c >= 0 && c < 8;

  function nombreCasilla(i) {
    return COLUMNAS[columna(i)] + (8 - fila(i));
  }

  function indiceCasilla(nombre) {
    if (typeof nombre !== 'string' || !/^[a-h][1-8]$/.test(nombre)) return -1;
    return indice(8 - Number(nombre[1]), nombre.charCodeAt(0) - 97);
  }

  const colorDe = (pieza) => (pieza === pieza.toUpperCase() ? BLANCAS : NEGRAS);
  const tipoDe = (pieza) => pieza.toLowerCase();
  const contrario = (color) => (color === BLANCAS ? NEGRAS : BLANCAS);
  const piezaDeColor = (tipo, color) => (color === BLANCAS ? tipo.toUpperCase() : tipo.toLowerCase());

  // Direcciones como [cambio de fila, cambio de columna]
  const DIR_TORRE = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  const DIR_ALFIL = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const DIR_REY = DIR_TORRE.concat(DIR_ALFIL);
  const SALTOS_CABALLO = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];

  // ------------------------------------------------------------------
  // FEN: el "texto" que describe una posición completa
  // ------------------------------------------------------------------
  function leerFEN(fen) {
    if (typeof fen !== 'string') throw new Error('FEN inválido: debe ser texto');
    const partes = fen.trim().split(/\s+/);
    if (partes.length < 4 || partes.length > 6) throw new Error('FEN inválido: número de campos');
    const [colocacion, turno, textoEnroque, textoAlPaso] = partes;
    const medio = partes.length > 4 ? Number(partes[4]) : 0;
    const numero = partes.length > 5 ? Number(partes[5]) : 1;

    const filas = colocacion.split('/');
    if (filas.length !== 8) throw new Error('FEN inválido: deben ser 8 filas');
    const tablero = new Array(64).fill(null);
    for (let f = 0; f < 8; f++) {
      let c = 0;
      for (const ch of filas[f]) {
        if (ch >= '1' && ch <= '8') {
          c += Number(ch);
        } else if ('pnbrqkPNBRQK'.includes(ch)) {
          if (c > 7) throw new Error('FEN inválido: fila demasiado larga');
          tablero[indice(f, c)] = ch;
          c++;
        } else {
          throw new Error('FEN inválido: carácter "' + ch + '"');
        }
      }
      if (c !== 8) throw new Error('FEN inválido: cada fila debe tener 8 casillas');
    }

    if (turno !== BLANCAS && turno !== NEGRAS) throw new Error('FEN inválido: turno');
    if (textoEnroque !== '-' && !/^K?Q?k?q?$/.test(textoEnroque)) throw new Error('FEN inválido: enroques');
    if (!Number.isInteger(medio) || medio < 0) throw new Error('FEN inválido: contador de medio movimientos');
    if (!Number.isInteger(numero) || numero < 1) throw new Error('FEN inválido: número de jugada');

    // Validaciones de sentido común
    const cuenta = (p) => tablero.filter((x) => x === p).length;
    if (cuenta('K') !== 1 || cuenta('k') !== 1) throw new Error('FEN inválido: debe haber un rey de cada color');
    for (let c = 0; c < 8; c++) {
      const arriba = tablero[indice(0, c)];
      const abajo = tablero[indice(7, c)];
      if (arriba === 'P' || arriba === 'p' || abajo === 'P' || abajo === 'p') {
        throw new Error('FEN inválido: no puede haber peones en la primera ni en la última fila');
      }
    }

    // Derechos de enroque: solo valen si el rey y la torre siguen en su lugar
    const enroques = {
      K: textoEnroque.includes('K') && tablero[60] === 'K' && tablero[63] === 'R',
      Q: textoEnroque.includes('Q') && tablero[60] === 'K' && tablero[56] === 'R',
      k: textoEnroque.includes('k') && tablero[4] === 'k' && tablero[7] === 'r',
      q: textoEnroque.includes('q') && tablero[4] === 'k' && tablero[0] === 'r',
    };

    // Casilla de captura al paso: solo se guarda si tiene sentido
    let alPaso = null;
    if (textoAlPaso !== '-') {
      const i = indiceCasilla(textoAlPaso);
      if (i < 0) throw new Error('FEN inválido: casilla al paso');
      const filaEsperada = turno === BLANCAS ? 2 : 5; // fila 6 si mueven blancas, fila 3 si mueven negras
      const direccion = turno === BLANCAS ? 1 : -1; // hacia donde quedó el peón que avanzó dos
      const peonRival = piezaDeColor('p', contrario(turno));
      if (
        fila(i) === filaEsperada &&
        !tablero[i] &&
        tablero[indice(fila(i) + direccion, columna(i))] === peonRival &&
        !tablero[indice(fila(i) - direccion, columna(i))]
      ) {
        alPaso = i;
      }
    }

    const estado = { tablero, turno, enroques, alPaso, medio, numero };
    if (reyAtacado(tablero, contrario(turno))) {
      throw new Error('FEN inválido: el rey del jugador que no mueve está en jaque');
    }
    return estado;
  }

  function colocacionFEN(tablero) {
    let texto = '';
    for (let f = 0; f < 8; f++) {
      let vacias = 0;
      for (let c = 0; c < 8; c++) {
        const p = tablero[indice(f, c)];
        if (!p) {
          vacias++;
        } else {
          if (vacias) {
            texto += vacias;
            vacias = 0;
          }
          texto += p;
        }
      }
      if (vacias) texto += vacias;
      if (f < 7) texto += '/';
    }
    return texto;
  }

  function textoEnroques(e) {
    const t = (e.K ? 'K' : '') + (e.Q ? 'Q' : '') + (e.k ? 'k' : '') + (e.q ? 'q' : '');
    return t || '-';
  }

  // La casilla al paso solo se escribe si de verdad se puede capturar al paso.
  function textoAlPaso(estado, legales) {
    if (estado.alPaso === null) return '-';
    return legales.some((m) => m.especial === 'alPaso') ? nombreCasilla(estado.alPaso) : '-';
  }

  // Clave para detectar posiciones repetidas (triple repetición)
  function clavePosicion(estado, legales) {
    return [colocacionFEN(estado.tablero), estado.turno, textoEnroques(estado.enroques), textoAlPaso(estado, legales)].join(' ');
  }

  // ------------------------------------------------------------------
  // ¿Una casilla está atacada por un color?
  // ------------------------------------------------------------------
  function atacada(tablero, i, porColor) {
    const f = fila(i);
    const c = columna(i);

    // Peones: un peón blanco ataca en diagonal hacia arriba,
    // así que buscamos peones blancos una fila más abajo (y al revés para negras).
    const filaPeon = porColor === BLANCAS ? f + 1 : f - 1;
    const peon = piezaDeColor('p', porColor);
    for (const dc of [-1, 1]) {
      if (dentro(filaPeon, c + dc) && tablero[indice(filaPeon, c + dc)] === peon) return true;
    }

    const caballo = piezaDeColor('n', porColor);
    for (const [df, dc] of SALTOS_CABALLO) {
      if (dentro(f + df, c + dc) && tablero[indice(f + df, c + dc)] === caballo) return true;
    }

    const rey = piezaDeColor('k', porColor);
    for (const [df, dc] of DIR_REY) {
      if (dentro(f + df, c + dc) && tablero[indice(f + df, c + dc)] === rey) return true;
    }

    const torre = piezaDeColor('r', porColor);
    const alfil = piezaDeColor('b', porColor);
    const dama = piezaDeColor('q', porColor);
    if (rayoAtaca(tablero, f, c, DIR_TORRE, torre, dama)) return true;
    if (rayoAtaca(tablero, f, c, DIR_ALFIL, alfil, dama)) return true;
    return false;
  }

  // Avanza en cada dirección hasta chocar con algo; ataca si lo primero que encuentra es pieza1 o pieza2.
  function rayoAtaca(tablero, f, c, direcciones, pieza1, pieza2) {
    for (const [df, dc] of direcciones) {
      let f2 = f + df;
      let c2 = c + dc;
      while (dentro(f2, c2)) {
        const p = tablero[indice(f2, c2)];
        if (p) {
          if (p === pieza1 || p === pieza2) return true;
          break;
        }
        f2 += df;
        c2 += dc;
      }
    }
    return false;
  }

  function reyAtacado(tablero, color) {
    const i = tablero.indexOf(piezaDeColor('k', color));
    if (i < 0) return false;
    return atacada(tablero, i, contrario(color));
  }

  // ------------------------------------------------------------------
  // Generación de movimientos
  // Un movimiento interno es: { de, a, pieza, captura, coronacion, especial }
  //   especial puede ser: null, 'doble' (peón avanza dos), 'alPaso',
  //   'enroqueCorto' o 'enroqueLargo'.
  // ------------------------------------------------------------------
  function nuevoMov(de, a, pieza, captura, coronacion, especial) {
    return { de, a, pieza, captura: captura || null, coronacion: coronacion || null, especial: especial || null };
  }

  // Movimientos "pseudo-legales": siguen el patrón de cada pieza,
  // pero todavía no revisamos si dejan al propio rey en jaque.
  function generarPseudo(estado) {
    const movs = [];
    const { tablero, turno } = estado;
    for (let i = 0; i < 64; i++) {
      const p = tablero[i];
      if (!p || colorDe(p) !== turno) continue;
      switch (tipoDe(p)) {
        case 'p': movsPeon(estado, i, movs); break;
        case 'n': movsSalto(estado, i, SALTOS_CABALLO, movs); break;
        case 'b': movsDeslizando(estado, i, DIR_ALFIL, movs); break;
        case 'r': movsDeslizando(estado, i, DIR_TORRE, movs); break;
        case 'q': movsDeslizando(estado, i, DIR_REY, movs); break;
        case 'k':
          movsSalto(estado, i, DIR_REY, movs);
          movsEnroque(estado, i, movs);
          break;
      }
    }
    return movs;
  }

  function movsPeon(estado, i, movs) {
    const { tablero, turno } = estado;
    const p = tablero[i];
    const f = fila(i);
    const c = columna(i);
    const avance = turno === BLANCAS ? -1 : 1; // las blancas suben (fila menor)
    const filaInicial = turno === BLANCAS ? 6 : 1;
    const filaFinal = turno === BLANCAS ? 0 : 7;
    const f1 = f + avance;
    if (!dentro(f1, c)) return;

    const agregar = (destino, captura, especial) => {
      if (f1 === filaFinal) {
        for (const t of ['q', 'r', 'b', 'n']) movs.push(nuevoMov(i, destino, p, captura, t, null));
      } else {
        movs.push(nuevoMov(i, destino, p, captura, null, especial));
      }
    };

    // Avanzar una casilla (y dos desde la posición inicial)
    const uno = indice(f1, c);
    if (!tablero[uno]) {
      agregar(uno, null, null);
      if (f === filaInicial) {
        const dos = indice(f + 2 * avance, c);
        if (!tablero[dos]) movs.push(nuevoMov(i, dos, p, null, null, 'doble'));
      }
    }

    // Capturas en diagonal (incluye la captura al paso)
    for (const dc of [-1, 1]) {
      const c2 = c + dc;
      if (!dentro(f1, c2)) continue;
      const destino = indice(f1, c2);
      const objetivo = tablero[destino];
      if (objetivo && colorDe(objetivo) !== turno) {
        agregar(destino, objetivo, null);
      } else if (!objetivo && destino === estado.alPaso) {
        const capturado = tablero[indice(f, c2)]; // el peón rival está al lado, no en el destino
        if (capturado === piezaDeColor('p', contrario(turno))) {
          movs.push(nuevoMov(i, destino, p, capturado, null, 'alPaso'));
        }
      }
    }
  }

  function movsSalto(estado, i, deltas, movs) {
    const { tablero, turno } = estado;
    const p = tablero[i];
    const f = fila(i);
    const c = columna(i);
    for (const [df, dc] of deltas) {
      if (!dentro(f + df, c + dc)) continue;
      const j = indice(f + df, c + dc);
      const objetivo = tablero[j];
      if (!objetivo) movs.push(nuevoMov(i, j, p));
      else if (colorDe(objetivo) !== turno) movs.push(nuevoMov(i, j, p, objetivo));
    }
  }

  function movsDeslizando(estado, i, direcciones, movs) {
    const { tablero, turno } = estado;
    const p = tablero[i];
    const f = fila(i);
    const c = columna(i);
    for (const [df, dc] of direcciones) {
      let f2 = f + df;
      let c2 = c + dc;
      while (dentro(f2, c2)) {
        const j = indice(f2, c2);
        const objetivo = tablero[j];
        if (!objetivo) {
          movs.push(nuevoMov(i, j, p));
        } else {
          if (colorDe(objetivo) !== turno) movs.push(nuevoMov(i, j, p, objetivo));
          break;
        }
        f2 += df;
        c2 += dc;
      }
    }
  }

  // Enroque: el rey no puede estar en jaque, ni pasar ni caer en una casilla atacada.
  function movsEnroque(estado, i, movs) {
    const { tablero, turno, enroques } = estado;
    const rival = contrario(turno);
    const base = turno === BLANCAS ? 56 : 0; // índice de la casilla "a" de la fila del rey
    const rey = piezaDeColor('k', turno);
    const torre = piezaDeColor('r', turno);
    if (i !== base + 4) return;
    const libre = (...casillas) => casillas.every((x) => !tablero[base + x]);
    const segura = (...casillas) => casillas.every((x) => !atacada(tablero, base + x, rival));

    const derechoCorto = turno === BLANCAS ? enroques.K : enroques.k;
    const derechoLargo = turno === BLANCAS ? enroques.Q : enroques.q;

    if (derechoCorto && tablero[base + 7] === torre && libre(5, 6) && segura(4, 5, 6)) {
      movs.push(nuevoMov(i, base + 6, rey, null, null, 'enroqueCorto'));
    }
    if (derechoLargo && tablero[base] === torre && libre(1, 2, 3) && segura(4, 3, 2)) {
      movs.push(nuevoMov(i, base + 2, rey, null, null, 'enroqueLargo'));
    }
  }

  // Aplica un movimiento y devuelve un estado NUEVO (no modifica el anterior).
  function aplicar(estado, m) {
    const tablero = estado.tablero.slice();
    const color = estado.turno;

    tablero[m.a] = m.coronacion ? piezaDeColor(m.coronacion, color) : m.pieza;
    tablero[m.de] = null;

    if (m.especial === 'alPaso') {
      tablero[indice(fila(m.de), columna(m.a))] = null; // quitar el peón capturado
    } else if (m.especial === 'enroqueCorto') {
      const base = indice(fila(m.de), 0);
      tablero[base + 5] = tablero[base + 7];
      tablero[base + 7] = null;
    } else if (m.especial === 'enroqueLargo') {
      const base = indice(fila(m.de), 0);
      tablero[base + 3] = tablero[base];
      tablero[base] = null;
    }

    // Derechos de enroque: se pierden si se mueve el rey, o si una torre sale
    // de su esquina o es capturada ahí.
    const enroques = Object.assign({}, estado.enroques);
    if (m.pieza === 'K') enroques.K = enroques.Q = false;
    if (m.pieza === 'k') enroques.k = enroques.q = false;
    for (const casilla of [m.de, m.a]) {
      if (casilla === 63) enroques.K = false;
      if (casilla === 56) enroques.Q = false;
      if (casilla === 7) enroques.k = false;
      if (casilla === 0) enroques.q = false;
    }

    const esPeon = tipoDe(m.pieza) === 'p';
    return {
      tablero,
      turno: contrario(color),
      enroques,
      alPaso: m.especial === 'doble' ? (m.de + m.a) / 2 : null,
      medio: esPeon || m.captura ? 0 : estado.medio + 1,
      numero: color === NEGRAS ? estado.numero + 1 : estado.numero,
    };
  }

  // Movimientos legales: los pseudo-legales que NO dejan al propio rey en jaque.
  function generarLegales(estado) {
    const legales = [];
    for (const m of generarPseudo(estado)) {
      const siguiente = aplicar(estado, m);
      if (!reyAtacado(siguiente.tablero, estado.turno)) legales.push(m);
    }
    return legales;
  }

  // ------------------------------------------------------------------
  // Notación algebraica (SAN), por ejemplo: e4, Nf3, exd5, O-O, e8=Q+, Qh4#
  // ------------------------------------------------------------------
  function sanDe(estado, m, legales) {
    let san;
    if (m.especial === 'enroqueCorto') {
      san = 'O-O';
    } else if (m.especial === 'enroqueLargo') {
      san = 'O-O-O';
    } else {
      const tipo = tipoDe(m.pieza);
      const destino = nombreCasilla(m.a);
      if (tipo === 'p') {
        san = m.captura ? COLUMNAS[columna(m.de)] + 'x' + destino : destino;
        if (m.coronacion) san += '=' + m.coronacion.toUpperCase();
      } else {
        // Si otra pieza igual puede ir a la misma casilla, hay que aclarar cuál se mueve.
        let aclaracion = '';
        const otras = legales.filter((o) => o.pieza === m.pieza && o.a === m.a && o.de !== m.de);
        if (otras.length) {
          const mismaColumna = otras.some((o) => columna(o.de) === columna(m.de));
          const mismaFila = otras.some((o) => fila(o.de) === fila(m.de));
          if (!mismaColumna) aclaracion = COLUMNAS[columna(m.de)];
          else if (!mismaFila) aclaracion = String(8 - fila(m.de));
          else aclaracion = nombreCasilla(m.de);
        }
        san = tipo.toUpperCase() + aclaracion + (m.captura ? 'x' : '') + destino;
      }
    }
    const siguiente = aplicar(estado, m);
    if (reyAtacado(siguiente.tablero, siguiente.turno)) {
      san += generarLegales(siguiente).length === 0 ? '#' : '+';
    }
    return san;
  }

  // Cuenta posiciones para pruebas (perft): número de partidas posibles a cierta profundidad.
  function perft(estado, profundidad) {
    if (profundidad === 0) return 1;
    const movs = generarLegales(estado);
    if (profundidad === 1) return movs.length;
    let total = 0;
    for (const m of movs) total += perft(aplicar(estado, m), profundidad - 1);
    return total;
  }

  function movPublico(m) {
    const desde = nombreCasilla(m.de);
    const hasta = nombreCasilla(m.a);
    return {
      desde,
      hasta,
      color: colorDe(m.pieza),
      pieza: tipoDe(m.pieza),
      captura: m.captura ? tipoDe(m.captura) : null,
      coronacion: m.coronacion,
      especial: m.especial,
      uci: desde + hasta + (m.coronacion || ''),
    };
  }

  // ------------------------------------------------------------------
  // La clase que usan el navegador y el servidor
  // ------------------------------------------------------------------
  class Ajedrez {
    constructor(fen) {
      this.cargar(fen || FEN_INICIAL);
    }

    cargar(fen) {
      this._estado = leerFEN(fen);
      this._historial = [];
      this._calcular();
      this._claves = [this._clave];
    }

    _calcular() {
      this._legales = generarLegales(this._estado);
      this._clave = clavePosicion(this._estado, this._legales);
    }

    fen() {
      const e = this._estado;
      return [colocacionFEN(e.tablero), e.turno, textoEnroques(e.enroques), textoAlPaso(e, this._legales), e.medio, e.numero].join(' ');
    }

    turno() {
      return this._estado.turno;
    }

    // Pieza en una casilla, por ejemplo pieza('e1') → 'K'. Devuelve null si está vacía.
    pieza(casilla) {
      const i = indiceCasilla(casilla);
      return i < 0 ? null : this._estado.tablero[i];
    }

    // Copia del tablero (64 casillas, de a8 a h1)
    tablero() {
      return this._estado.tablero.slice();
    }

    // Movimientos legales. Opciones: { casilla: 'e2' } para filtrar, { conSan: true } para incluir la notación.
    movimientos(opciones) {
      const op = opciones || {};
      let lista = this._legales;
      if (op.casilla) {
        const i = indiceCasilla(op.casilla);
        lista = lista.filter((m) => m.de === i);
      }
      return lista.map((m) => {
        const pub = movPublico(m);
        if (op.conSan) pub.san = sanDe(this._estado, m, this._legales);
        return pub;
      });
    }

    // Intenta hacer una jugada. Devuelve la jugada (con su SAN) o null si es ilegal.
    mover(jugada) {
      if (!jugada || typeof jugada !== 'object') return null;
      const de = indiceCasilla(jugada.desde);
      const a = indiceCasilla(jugada.hasta);
      if (de < 0 || a < 0) return null;
      const candidatos = this._legales.filter((m) => m.de === de && m.a === a);
      if (!candidatos.length) return null;

      let elegido = candidatos[0];
      if (elegido.coronacion) {
        const pieza = typeof jugada.coronacion === 'string' ? jugada.coronacion.toLowerCase() : 'q';
        elegido = candidatos.find((m) => m.coronacion === pieza);
        if (!elegido) return null;
      }

      const registro = movPublico(elegido);
      registro.san = sanDe(this._estado, elegido, this._legales);
      this._estado = aplicar(this._estado, elegido);
      this._historial.push(registro);
      this._calcular();
      this._claves.push(this._clave);
      return Object.assign({}, registro);
    }

    // Lista de jugadas en notación algebraica: ['e4', 'e5', 'Nf3', ...]
    historial() {
      return this._historial.map((h) => h.san);
    }

    // Lista de jugadas en formato corto: ['e2e4', 'e7e5', ...]
    historialUCI() {
      return this._historial.map((h) => h.uci);
    }

    ultimaJugada() {
      const h = this._historial[this._historial.length - 1];
      return h ? Object.assign({}, h) : null;
    }

    enJaque() {
      return reyAtacado(this._estado.tablero, this._estado.turno);
    }

    esJaqueMate() {
      return this.enJaque() && this._legales.length === 0;
    }

    esAhogado() {
      return !this.enJaque() && this._legales.length === 0;
    }

    // Tablas por material insuficiente: nadie puede dar mate.
    esMaterialInsuficiente() {
      const piezas = [];
      this._estado.tablero.forEach((p, i) => {
        if (p && tipoDe(p) !== 'k') piezas.push({ tipo: tipoDe(p), i });
      });
      if (piezas.length === 0) return true; // rey contra rey
      if (piezas.length === 1 && (piezas[0].tipo === 'n' || piezas[0].tipo === 'b')) return true;
      // Solo alfiles, y todos en casillas del mismo color
      if (piezas.every((x) => x.tipo === 'b')) {
        const colorCasilla = (i) => (fila(i) + columna(i)) % 2;
        return piezas.every((x) => colorCasilla(x.i) === colorCasilla(piezas[0].i));
      }
      return false;
    }

    // Tablas por triple repetición de la misma posición.
    esTriplicacion() {
      let veces = 0;
      for (const clave of this._claves) if (clave === this._clave) veces++;
      return veces >= 3;
    }

    // Tablas por la regla de los 50 movimientos (100 medios movimientos sin captura ni movimiento de peón).
    esRegla50() {
      return this._estado.medio >= 100;
    }

    // null si la partida sigue; si terminó: { tipo, ganador } (ganador es 'w', 'b' o null si son tablas)
    resultado() {
      if (this.esJaqueMate()) return { tipo: 'jaquemate', ganador: contrario(this.turno()) };
      if (this.esAhogado()) return { tipo: 'ahogado', ganador: null };
      if (this.esMaterialInsuficiente()) return { tipo: 'material', ganador: null };
      if (this.esTriplicacion()) return { tipo: 'repeticion', ganador: null };
      if (this.esRegla50()) return { tipo: 'cincuenta', ganador: null };
      return null;
    }

    terminado() {
      return this.resultado() !== null;
    }

    casillaDelRey(color) {
      const i = this._estado.tablero.indexOf(piezaDeColor('k', color));
      return i < 0 ? null : nombreCasilla(i);
    }
  }

  return {
    Ajedrez,
    FEN_INICIAL,
    nombreCasilla,
    indiceCasilla,
    // Solo para las pruebas automáticas:
    _interno: { leerFEN, generarLegales, aplicar, perft },
  };
});
