// Pruebas automáticas del servidor WebSocket (el árbitro).
// Se corren con:  npm test
//
// Para simular que "se va el internet" usamos un pequeño intermediario (proxy)
// entre el jugador y el servidor: cuando lo "cortamos", los datos dejan de pasar
// en los dos sentidos, pero nadie recibe aviso de que la conexión murió,
// igual que cuando se cae el WiFi de verdad.
'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const WebSocket = require('ws');
const { crearServidor } = require('../servidor/server.js');

const OPCIONES = { puerto: 0, secreto: 'secreto-de-prueba', intervaloLatidoMs: 150, segundosAbandono: 1, silencioso: true };
const pendientes = [];
after(async () => {
  for (const fn of pendientes) await fn();
});

async function iniciarServidor(extra) {
  const servidor = crearServidor(Object.assign({}, OPCIONES, extra || {}));
  const puerto = await servidor.escuchar();
  pendientes.push(() => servidor.cerrar());
  return { servidor, puerto };
}

class Cliente {
  constructor(puerto, opcionesWs) {
    this.mensajes = [];
    this.esperas = [];
    this.ws = new WebSocket('ws://127.0.0.1:' + puerto, opcionesWs);
    this.ws.on('message', (datos) => {
      this.mensajes.push(JSON.parse(datos));
      this._revisar();
    });
    this.ws.on('error', () => {});
    this.cierre = new Promise((resolve) => this.ws.on('close', (codigo) => resolve(codigo)));
    pendientes.push(() => this.ws.terminate());
  }
  enviar(objeto) {
    this.ws.send(JSON.stringify(objeto));
  }
  olvidar() {
    this.mensajes = [];
  }
  esperar(filtro, ms) {
    return new Promise((resolve, reject) => {
      const espera = { filtro, resolve };
      espera.timer = setTimeout(() => {
        this.esperas.splice(this.esperas.indexOf(espera), 1);
        reject(new Error('Tiempo agotado esperando un mensaje. Recibidos: ' + JSON.stringify(this.mensajes.map((m) => m.tipo))));
      }, ms || 3000);
      this.esperas.push(espera);
      this._revisar();
    });
  }
  _revisar() {
    for (const espera of [...this.esperas]) {
      const k = this.mensajes.findIndex(espera.filtro);
      if (k >= 0) {
        const [m] = this.mensajes.splice(k, 1);
        clearTimeout(espera.timer);
        this.esperas.splice(this.esperas.indexOf(espera), 1);
        espera.resolve(m);
      }
    }
  }
  // Sin mensajes de un tipo durante cierto tiempo
  async noRecibe(filtro, ms) {
    await new Promise((r) => setTimeout(r, ms));
    assert.equal(this.mensajes.filter(filtro).length, 0, 'no debería haber llegado: ' + JSON.stringify(this.mensajes.filter(filtro)));
  }
}

const esEstado = (cond) => (m) => m.tipo === 'estado' && (!cond || cond(m));
const esTipo = (tipo) => (m) => m.tipo === tipo;
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

// Crea una sala con dos jugadores y devuelve todo lo necesario.
async function partidaNueva(puertoA, puertoB) {
  const a = new Cliente(puertoA);
  await a.esperar(esTipo('hola'));
  a.enviar({ tipo: 'crear', color: 'w', nombre: 'Ana' });
  const bienvenidaA = await a.esperar(esTipo('bienvenida'));
  const b = new Cliente(puertoB || puertoA);
  await b.esperar(esTipo('hola'));
  b.enviar({ tipo: 'unirse', codigo: bienvenidaA.codigo, nombre: 'Beto' });
  const bienvenidaB = await b.esperar(esTipo('bienvenida'));
  await a.esperar(esEstado((m) => m.jugadores.b.conectado));
  await b.esperar(esEstado((m) => m.jugadores.b.conectado));
  a.olvidar();
  b.olvidar();
  return { a, b, codigo: bienvenidaA.codigo, tokenA: bienvenidaA.token, tokenB: bienvenidaB.token };
}

async function mover(jugador, otro, desde, hasta, numJugadas, extra) {
  jugador.enviar(Object.assign({ tipo: 'mover', desde, hasta, numJugadas }, extra || {}));
  const estado = await otro.esperar(esEstado((m) => m.numJugadas === numJugadas + 1));
  await jugador.esperar(esEstado((m) => m.numJugadas === numJugadas + 1));
  return estado;
}

// Proxy que puede "cortar el internet" de un jugador
function crearProxy(puertoDestino) {
  const pares = new Set();
  let cortado = false;
  const servidor = net.createServer((cliente) => {
    if (cortado) return cliente.destroy(); // sin internet: ni siquiera se puede conectar
    const destino = net.connect(puertoDestino, '127.0.0.1');
    const par = { cliente, destino, congelado: false };
    pares.add(par);
    cliente.on('data', (d) => !par.congelado && destino.write(d));
    destino.on('data', (d) => !par.congelado && cliente.write(d));
    // Si el cable está "cortado", un lado no se entera de que el otro cerró
    cliente.on('close', () => !par.congelado && destino.destroy());
    destino.on('close', () => !par.congelado && cliente.destroy());
    cliente.on('error', () => {});
    destino.on('error', () => {});
  });
  pendientes.push(() => {
    for (const p of pares) {
      p.cliente.destroy();
      p.destino.destroy();
    }
    return new Promise((r) => servidor.close(r));
  });
  return {
    escuchar: () => new Promise((r) => servidor.listen(0, '127.0.0.1', () => r(servidor.address().port))),
    cortar() {
      cortado = true;
      for (const p of pares) p.congelado = true;
    },
    restaurar() {
      cortado = false;
    },
  };
}

// ---------------------------------------------------------------------

test('crear sala, entrar y jugar; el servidor valida turnos y jugadas', async () => {
  const { puerto } = await iniciarServidor();
  const a = new Cliente(puerto);
  await a.esperar(esTipo('hola'));
  a.enviar({ tipo: 'crear', color: 'w', nombre: 'Ana' });
  const bienvenida = await a.esperar(esTipo('bienvenida'));
  assert.equal(bienvenida.color, 'w');
  assert.match(bienvenida.codigo, /^[A-Z2-9]{6}$/);
  assert.ok(bienvenida.token.length >= 32);

  // Sin rival todavía no se puede mover
  a.enviar({ tipo: 'mover', desde: 'e2', hasta: 'e4', numJugadas: 0 });
  assert.equal((await a.esperar(esTipo('rechazada'))).motivo, 'esperando_rival');

  const b = new Cliente(puerto);
  await b.esperar(esTipo('hola'));
  b.enviar({ tipo: 'unirse', codigo: bienvenida.codigo.toLowerCase(), nombre: 'Beto' });
  const bienvenidaB = await b.esperar(esTipo('bienvenida'));
  assert.equal(bienvenidaB.color, 'b');
  const estado = await a.esperar(esEstado((m) => m.jugadores.b.conectado));
  assert.equal(estado.jugadores.w.nombre, 'Ana');
  assert.equal(estado.jugadores.b.nombre, 'Beto');

  b.enviar({ tipo: 'mover', desde: 'e7', hasta: 'e5', numJugadas: 0 });
  assert.equal((await b.esperar(esTipo('rechazada'))).motivo, 'no_es_tu_turno');

  a.enviar({ tipo: 'mover', desde: 'e2', hasta: 'e5', numJugadas: 0 });
  assert.equal((await a.esperar(esTipo('rechazada'))).motivo, 'ilegal');

  const tras1 = await mover(a, b, 'e2', 'e4', 0);
  assert.deepEqual(tras1.jugadas, ['e4']);
  assert.equal(tras1.turno, 'b');

  // Una jugada hecha sobre un tablero viejo se rechaza
  b.enviar({ tipo: 'mover', desde: 'e7', hasta: 'e5', numJugadas: 0 });
  assert.equal((await b.esperar(esTipo('rechazada'))).motivo, 'desactualizada');
  await mover(b, a, 'e7', 'e5', 1);
});

test('SE VA EL INTERNET: la jugada hecha sin conexión nunca le llega al rival', async () => {
  const { puerto } = await iniciarServidor();
  const proxyA = crearProxy(puerto);
  const puertoA = await proxyA.escuchar();
  const { a, b, tokenA, codigo } = await partidaNueva(puertoA, puerto);

  await mover(a, b, 'e2', 'e4', 0);
  await mover(b, a, 'e7', 'e5', 1);

  // Se le va el internet a A (sin que nadie reciba aviso)...
  proxyA.cortar();
  // ...y A "mueve" en su pantalla. El mensaje nunca sale de su casa.
  a.enviar({ tipo: 'mover', desde: 'g1', hasta: 'f3', numJugadas: 2 });

  // El servidor detecta con el latido que A ya no responde y se lo avisa a B.
  const aviso = await b.esperar(esEstado((m) => !m.jugadores.w.conectado), 3000);
  assert.equal(aviso.numJugadas, 2, 'para B, A no movió');
  assert.equal(aviso.turno, 'w');
  assert.deepEqual(aviso.jugadas, ['e4', 'e5']);
  await b.noRecibe(esEstado((m) => m.numJugadas > 2), 500);

  // Vuelve el internet: el navegador de A se reconecta con su token...
  proxyA.restaurar();
  const a2 = new Cliente(puertoA);
  await a2.esperar(esTipo('hola'));
  a2.enviar({ tipo: 'unirse', codigo, token: tokenA });
  assert.equal((await a2.esperar(esTipo('bienvenida'))).color, 'w');
  const real = await a2.esperar(esEstado());
  // ...y recibe el tablero REAL: su jugada no existe, le sigue tocando.
  assert.equal(real.numJugadas, 2);
  assert.equal(real.turno, 'w');
  await b.esperar(esEstado((m) => m.jugadores.w.conectado));

  // Ahora sí puede jugar y B lo ve.
  const tras = await mover(a2, b, 'g1', 'f3', 2);
  assert.deepEqual(tras.jugadas, ['e4', 'e5', 'Nf3']);
});

test('si la conexión se cae DESPUÉS de que el servidor aceptó la jugada, la jugada sí cuenta para los dos', async () => {
  const { puerto } = await iniciarServidor();
  const proxyA = crearProxy(puerto);
  const puertoA = await proxyA.escuchar();
  const { a, b, tokenA, codigo } = await partidaNueva(puertoA, puerto);

  a.enviar({ tipo: 'mover', desde: 'd2', hasta: 'd4', numJugadas: 0 });
  await b.esperar(esEstado((m) => m.numJugadas === 1)); // el servidor ya la aceptó
  proxyA.cortar(); // y justo después se va el internet de A

  await b.esperar(esEstado((m) => !m.jugadores.w.conectado), 3000);
  proxyA.restaurar();
  const a2 = new Cliente(puertoA);
  await a2.esperar(esTipo('hola'));
  a2.enviar({ tipo: 'unirse', codigo, token: tokenA });
  const real = await a2.esperar(esEstado());
  assert.deepEqual(real.jugadas, ['d4'], 'A ve su jugada porque el servidor sí la registró');
  assert.equal(real.turno, 'b');
});

test('recargar la página o abrirla en otra pestaña conserva el asiento', async () => {
  const { puerto } = await iniciarServidor();
  const { a, b, tokenA, codigo } = await partidaNueva(puerto);
  const a2 = new Cliente(puerto);
  await a2.esperar(esTipo('hola'));
  a2.enviar({ tipo: 'unirse', codigo, token: tokenA });
  assert.equal((await a2.esperar(esTipo('bienvenida'))).color, 'w');
  // La pestaña vieja recibe aviso y se cierra con el código 4001 (no debe reconectarse sola)
  await a.esperar(esTipo('reemplazado'));
  assert.equal(await a.cierre, 4001);
  await mover(a2, b, 'c2', 'c4', 0);
});

test('un tercero entra como espectador y no puede mover; código inexistente da error', async () => {
  const { puerto } = await iniciarServidor();
  const { a, b, codigo } = await partidaNueva(puerto);
  const c = new Cliente(puerto);
  await c.esperar(esTipo('hola'));
  c.enviar({ tipo: 'unirse', codigo });
  const bienvenida = await c.esperar(esTipo('bienvenida'));
  assert.equal(bienvenida.rol, 'espectador');
  await c.esperar(esEstado((m) => m.espectadores === 1));
  c.enviar({ tipo: 'mover', desde: 'e2', hasta: 'e4', numJugadas: 0 });
  assert.equal((await c.esperar(esTipo('rechazada'))).motivo, 'no_eres_jugador');
  await mover(a, b, 'e2', 'e4', 0);
  await c.esperar(esEstado((m) => m.numJugadas === 1));

  const d = new Cliente(puerto);
  await d.esperar(esTipo('hola'));
  d.enviar({ tipo: 'unirse', codigo: 'ZZZZZZ' });
  assert.equal((await d.esperar(esTipo('error'))).codigo, 'sala_no_existe');
});

test('jaque mate termina la partida y ya no se puede mover', async () => {
  const { puerto } = await iniciarServidor();
  const { a, b } = await partidaNueva(puerto);
  await mover(a, b, 'f2', 'f3', 0);
  await mover(b, a, 'e7', 'e5', 1);
  await mover(a, b, 'g2', 'g4', 2);
  const final = await mover(b, a, 'd8', 'h4', 3);
  assert.deepEqual(final.fin, { tipo: 'jaquemate', ganador: 'b' });
  assert.equal(final.jugadas[3], 'Qh4#');
  a.enviar({ tipo: 'mover', desde: 'a2', hasta: 'a3', numJugadas: 4 });
  assert.equal((await a.esperar(esTipo('rechazada'))).motivo, 'partida_terminada');
});

test('tablas de común acuerdo, y mover en lugar de aceptar las rechaza', async () => {
  const { puerto } = await iniciarServidor();
  const { a, b } = await partidaNueva(puerto);
  a.enviar({ tipo: 'ofrecer_tablas' });
  await b.esperar(esEstado((m) => m.ofertaTablas === 'w'));
  await mover(a, b, 'e2', 'e4', 0); // la oferta de A sigue en pie aunque A mueva
  const conOferta = await mover(b, a, 'e7', 'e5', 1); // B mueve: rechaza la oferta
  assert.equal(conOferta.ofertaTablas, null);
  b.enviar({ tipo: 'ofrecer_tablas' });
  await a.esperar(esEstado((m) => m.ofertaTablas === 'b'));
  a.enviar({ tipo: 'responder_tablas', acepta: true });
  const fin = await b.esperar(esEstado((m) => m.fin));
  assert.deepEqual(fin.fin, { tipo: 'acuerdo', ganador: null });
});

test('rendirse y revancha (con colores cambiados)', async () => {
  const { puerto } = await iniciarServidor();
  const { a, b, tokenA, codigo } = await partidaNueva(puerto);
  b.enviar({ tipo: 'rendirse' });
  const fin = await a.esperar(esEstado((m) => m.fin));
  assert.deepEqual(fin.fin, { tipo: 'rendicion', ganador: 'w' });

  a.enviar({ tipo: 'revancha' });
  await b.esperar(esEstado((m) => m.revancha.w));
  b.enviar({ tipo: 'revancha' });
  const nuevaA = await a.esperar(esTipo('bienvenida'));
  const nuevaB = await b.esperar(esTipo('bienvenida'));
  assert.equal(nuevaA.color, 'b');
  assert.equal(nuevaB.color, 'w');
  const estado = await a.esperar(esEstado((m) => m.partida === 2));
  assert.equal(estado.fin, null);
  assert.equal(estado.numJugadas, 0);
  // Ahora B (blancas) abre
  await mover(b, a, 'e2', 'e4', 0);
  // El token de A ahora corresponde a las negras
  const a2 = new Cliente(puerto);
  await a2.esperar(esTipo('hola'));
  a2.enviar({ tipo: 'unirse', codigo, token: tokenA });
  assert.equal((await a2.esperar(esTipo('bienvenida'))).color, 'b');
});

test('abandono: solo se puede reclamar después del tiempo de espera', async () => {
  const { puerto } = await iniciarServidor();
  const { a, b } = await partidaNueva(puerto);
  a.ws.close();
  await b.esperar(esEstado((m) => !m.jugadores.w.conectado && m.jugadores.w.desconectadoHaceMs !== null));
  b.enviar({ tipo: 'reclamar_abandono' });
  assert.match((await b.esperar(esTipo('aviso'))).texto, /Espera/);
  await dormir(1100);
  b.enviar({ tipo: 'reclamar_abandono' });
  const fin = await b.esperar(esEstado((m) => m.fin));
  assert.deepEqual(fin.fin, { tipo: 'abandono', ganador: 'b' });
});

test('SI EL SERVIDOR SE REINICIA: la partida se recupera con el respaldo firmado', async () => {
  const s1 = crearServidor(OPCIONES);
  const puerto = await s1.escuchar();
  const { a, b, tokenA, tokenB, codigo } = await partidaNueva(puerto);
  await mover(a, b, 'e2', 'e4', 0);
  await mover(b, a, 'c7', 'c5', 1);
  const ultimo = await (async () => {
    a.enviar({ tipo: 'mover', desde: 'g1', hasta: 'f3', numJugadas: 2 });
    await b.esperar(esEstado((m) => m.numJugadas === 3));
    return a.esperar(esEstado((m) => m.numJugadas === 3));
  })();

  await s1.caer(); // se cae el servidor: todas las partidas en memoria se pierden
  await a.cierre;
  const s2 = crearServidor(Object.assign({}, OPCIONES, { puerto }));
  await s2.escuchar();
  pendientes.push(() => s2.cerrar());

  // A vuelve: la sala ya no existe...
  const a2 = new Cliente(puerto);
  await a2.esperar(esTipo('hola'));
  a2.enviar({ tipo: 'unirse', codigo, token: tokenA });
  assert.equal((await a2.esperar(esTipo('error'))).codigo, 'sala_no_existe');

  // ...un respaldo alterado no sirve...
  const alterado = JSON.parse(ultimo.respaldo.datos);
  alterado.jugadas.pop();
  a2.enviar({ tipo: 'restaurar', token: tokenA, respaldo: { datos: JSON.stringify(alterado), firma: ultimo.respaldo.firma } });
  assert.equal((await a2.esperar(esTipo('error'))).codigo, 'respaldo_invalido');
  // ...ni uno verdadero con un token que no es de la partida...
  a2.enviar({ tipo: 'restaurar', token: 'token-falso', respaldo: ultimo.respaldo });
  assert.equal((await a2.esperar(esTipo('error'))).codigo, 'respaldo_invalido');

  // ...pero el respaldo verdadero con su token sí la recupera.
  a2.enviar({ tipo: 'restaurar', token: tokenA, respaldo: ultimo.respaldo });
  assert.equal((await a2.esperar(esTipo('bienvenida'))).color, 'w');
  const recuperado = await a2.esperar(esEstado());
  assert.deepEqual(recuperado.jugadas, ['e4', 'c5', 'Nf3']);
  assert.equal(recuperado.jugadores.b.conectado, false);

  // B entra normal con su token
  const b2 = new Cliente(puerto);
  await b2.esperar(esTipo('hola'));
  b2.enviar({ tipo: 'unirse', codigo, token: tokenB });
  assert.equal((await b2.esperar(esTipo('bienvenida'))).color, 'b');
  await a2.esperar(esEstado((m) => m.jugadores.b.conectado));
  await mover(b2, a2, 'd7', 'd6', 3);
});

test('un servidor con otro SECRETO no acepta el respaldo', async () => {
  const s1 = await iniciarServidor();
  const { a, b } = await partidaNueva(s1.puerto);
  const estado = await (async () => {
    a.enviar({ tipo: 'mover', desde: 'e2', hasta: 'e4', numJugadas: 0 });
    await b.esperar(esEstado((m) => m.numJugadas === 1));
    return a.esperar(esEstado((m) => m.numJugadas === 1));
  })();
  const otro = await iniciarServidor({ secreto: 'otro-secreto' });
  const c = new Cliente(otro.puerto);
  await c.esperar(esTipo('hola'));
  const tokenA = 'cualquiera';
  c.enviar({ tipo: 'restaurar', token: tokenA, respaldo: estado.respaldo });
  assert.equal((await c.esperar(esTipo('error'))).codigo, 'respaldo_invalido');
});

test('mensajes raros o malintencionados no rompen el servidor', async () => {
  const { puerto } = await iniciarServidor();
  const c = new Cliente(puerto);
  await c.esperar(esTipo('hola'));
  c.ws.send('esto no es JSON');
  assert.equal((await c.esperar(esTipo('error'))).codigo, 'mensaje_invalido');
  c.enviar({ tipo: '__proto__' });
  assert.equal((await c.esperar(esTipo('error'))).codigo, 'mensaje_invalido');
  c.enviar({ tipo: 'constructor' });
  assert.equal((await c.esperar(esTipo('error'))).codigo, 'mensaje_invalido');
  c.enviar({ sin: 'tipo' });
  assert.equal((await c.esperar(esTipo('error'))).codigo, 'mensaje_invalido');
  c.ws.send(Buffer.from([1, 2, 3]), { binary: true });
  assert.equal((await c.esperar(esTipo('error'))).codigo, 'mensaje_invalido');
  c.enviar({ tipo: 'mover', desde: { x: 1 }, hasta: null, numJugadas: 'a' });
  assert.equal((await c.esperar(esTipo('rechazada'))).motivo, 'no_eres_jugador');
  c.enviar({ tipo: 'unirse', codigo: { raro: true } });
  assert.equal((await c.esperar(esTipo('error'))).codigo, 'sala_no_existe');
  c.enviar({ tipo: 'restaurar', respaldo: 'nada' });
  assert.equal((await c.esperar(esTipo('error'))).codigo, 'respaldo_invalido');
  c.enviar({ tipo: 'crear', color: 'morado', nombre: '<script>alert(1)</script>' + 'x'.repeat(100) });
  await c.esperar(esTipo('bienvenida'));
  const estado = await c.esperar(esEstado());
  const nombre = estado.jugadores.w.nombre || estado.jugadores.b.nombre;
  assert.ok(!nombre.includes('<') && nombre.length <= 20, 'el nombre se limpia');
  // Sigue funcionando normal
  c.enviar({ tipo: 'ping', t: 7 });
  assert.equal((await c.esperar(esTipo('pong'))).t, 7);
});

test('demasiados mensajes seguidos: el servidor corta esa conexión', async () => {
  const { puerto } = await iniciarServidor();
  const c = new Cliente(puerto);
  await c.esperar(esTipo('hola'));
  for (let k = 0; k < 80; k++) c.enviar({ tipo: 'ping', t: k });
  assert.equal((await c.esperar(esTipo('error'))).codigo, 'demasiados_mensajes');
  assert.equal(await c.cierre, 4008);
});

test('origen no permitido: se rechaza con un mensaje claro', async () => {
  const { puerto } = await iniciarServidor({ origenes: ['https://midominio.com'] });
  const malo = new Cliente(puerto, { origin: 'https://otro-sitio.com' });
  assert.equal((await malo.esperar(esTipo('error'))).codigo, 'origen_no_permitido');
  assert.equal(await malo.cierre, 4003);
  const bueno = new Cliente(puerto, { origin: 'https://midominio.com' });
  await bueno.esperar(esTipo('hola'));
});

test('el servidor manda latidos y corta conexiones que no contestan', async () => {
  const { puerto } = await iniciarServidor();
  const proxy = crearProxy(puerto);
  const p = await proxy.escuchar();
  const c = new Cliente(p);
  await c.esperar(esTipo('hola'));
  await c.esperar(esTipo('latido'));
  c.enviar({ tipo: 'crear', color: 'b' });
  const bienvenida = await c.esperar(esTipo('bienvenida'));
  proxy.cortar();
  // Un observador ve que el creador quedó desconectado
  const obs = new Cliente(puerto);
  await obs.esperar(esTipo('hola'));
  obs.enviar({ tipo: 'unirse', codigo: bienvenida.codigo });
  await obs.esperar(esEstado((m) => m.jugadores.b.ocupado && !m.jugadores.b.conectado), 3000);
});

test('HTTP: /salud responde y no se pueden leer archivos fuera de public/', async () => {
  const { puerto } = await iniciarServidor();
  const salud = await fetch('http://127.0.0.1:' + puerto + '/salud').then((r) => r.json());
  assert.equal(salud.ok, true);
  const reglas = await fetch('http://127.0.0.1:' + puerto + '/reglas.js');
  assert.equal(reglas.status, 200);
  const prohibido = await fetch('http://127.0.0.1:' + puerto + '/%2e%2e/package.json');
  assert.notEqual(prohibido.status, 200);
  const config = await fetch('http://127.0.0.1:' + puerto + '/config.js').then((r) => r.text());
  assert.match(config, /mismoServidor: true/);
});
