'use strict';
/*
 * server.js — El "árbitro" del ajedrez en línea (servidor WebSocket).
 *
 * Qué hace:
 *   1. Acepta las conexiones WebSocket de los navegadores.
 *   2. Guarda las partidas (cada una en una "sala" con un código) y revisa cada
 *      jugada con las reglas (public/reglas.js). Es la ÚNICA fuente de verdad:
 *      una jugada solo existe si el servidor la aceptó. Por eso, si a un jugador
 *      se le va el internet y "mueve", al otro no le aparece nada.
 *   3. Cada vez que algo cambia, les manda el estado completo a todos los de la sala.
 *
 * También sirve la carpeta public/ por HTTP, para que pruebes todo en tu laptop:
 *     npm start   →   abre http://localhost:3000
 *
 * Variables de entorno (en Render se ponen en la sección "Environment"):
 *   PORT                 Puerto donde escucha (Render lo pone solo).
 *   SECRETO              Texto largo y secreto. Sirve para firmar los respaldos de
 *                        las partidas y recuperarlas si el servidor se reinicia.
 *   ORIGENES_PERMITIDOS  Sitios que pueden conectarse, separados por comas.
 *                        Ejemplo: https://tudominio.com,https://www.tudominio.com
 *   SEGUNDOS_ABANDONO    Segundos que deben pasar con el rival desconectado para
 *                        poder reclamar la victoria (por defecto 60).
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');
const { Ajedrez } = require('../public/reglas.js');

const VERSION_PROTOCOLO = 1;
const CARPETA_PUBLICA = path.join(__dirname, '..', 'public');
const ALFABETO_CODIGO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin O, 0, I ni 1 para que no se confundan
const LARGO_CODIGO = 6;
const MAX_SALAS = 2000;
const MAX_MENSAJES_POR_10S = 60;
const DIAS_VALIDEZ_RESPALDO = 3;

const TIPOS_ARCHIVO = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

// Textos que ve el jugador cuando el servidor rechaza una jugada
const MOTIVOS_RECHAZO = {
  no_eres_jugador: 'Solo los jugadores pueden mover.',
  partida_terminada: 'La partida ya terminó.',
  esperando_rival: 'Espera a que entre tu rival.',
  no_es_tu_turno: 'No es tu turno.',
  desactualizada: 'Tu tablero no estaba actualizado. Ya tienes el tablero correcto.',
  ilegal: 'Esa jugada no es legal.',
};

const contrario = (color) => (color === 'w' ? 'b' : 'w');
const nombreColor = (color) => (color === 'w' ? 'blancas' : 'negras');
const desdeUCI = (uci) => ({ desde: String(uci).slice(0, 2), hasta: String(uci).slice(2, 4), coronacion: String(uci)[4] });

function leerConfiguracion(opciones) {
  const env = process.env;
  const origenesTexto = opciones.origenes !== undefined ? opciones.origenes.join(',') : env.ORIGENES_PERMITIDOS || '';
  return {
    puerto: opciones.puerto !== undefined ? opciones.puerto : Number(env.PORT) || 3000,
    secreto: opciones.secreto !== undefined ? opciones.secreto : env.SECRETO || '',
    origenes: origenesTexto.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean),
    segundosAbandono: opciones.segundosAbandono || Number(env.SEGUNDOS_ABANDONO) || 60,
    intervaloLatidoMs: opciones.intervaloLatidoMs || Number(env.INTERVALO_LATIDO_MS) || 5000,
    horasLimpieza: opciones.horasLimpieza || 6,
    silencioso: Boolean(opciones.silencioso),
  };
}

function crearServidor(opciones) {
  const config = leerConfiguracion(opciones || {});
  const log = config.silencioso ? () => {} : (...args) => console.log(new Date().toISOString(), ...args);

  if (!config.secreto) {
    config.secreto = crypto.randomBytes(32).toString('hex');
    log('Aviso: no definiste SECRETO. Si el servidor se reinicia, las partidas en curso no se podrán recuperar.');
  }
  if (!config.origenes.length) {
    log('Aviso: ORIGENES_PERMITIDOS está vacío, así que se acepta cualquier sitio (está bien para pruebas).');
  }

  const salas = new Map(); // código → sala

  // ------------------------------------------------------------------
  // Utilidades
  // ------------------------------------------------------------------
  const hash = (texto) => crypto.createHash('sha256').update(String(texto)).digest('hex');
  const firmar = (texto) => crypto.createHmac('sha256', config.secreto).update(texto).digest('hex');
  const nuevoToken = () => crypto.randomBytes(24).toString('hex');
  const limpiarNombre = (n) => String(n == null ? '' : n).replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 20);
  const limpiarCodigo = (c) => String(c == null ? '' : c).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);

  function firmaValida(texto, firma) {
    if (typeof texto !== 'string' || typeof firma !== 'string') return false;
    const esperada = Buffer.from(firmar(texto), 'hex');
    const recibida = Buffer.from(firma, 'hex');
    return recibida.length === esperada.length && crypto.timingSafeEqual(recibida, esperada);
  }

  function nuevoCodigo() {
    for (;;) {
      let codigo = '';
      for (let k = 0; k < LARGO_CODIGO; k++) codigo += ALFABETO_CODIGO[crypto.randomInt(ALFABETO_CODIGO.length)];
      if (!salas.has(codigo)) return codigo;
    }
  }

  function enviar(socket, mensaje) {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(typeof mensaje === 'string' ? mensaje : JSON.stringify(mensaje));
    }
  }
  const enviarError = (socket, codigo, texto) => enviar(socket, { tipo: 'error', codigo, texto });
  const aviso = (socket, texto) => enviar(socket, { tipo: 'aviso', texto });

  // ------------------------------------------------------------------
  // Salas (partidas)
  // ------------------------------------------------------------------
  // Cada asiento (blancas o negras) guarda el HASH del token del jugador, no el token.
  // El token es como la "llave" del asiento: con él, el jugador recupera su lugar
  // si se desconecta o recarga la página.
  const asientoVacio = () => ({ hashToken: null, nombre: '', socket: null, desconectadoDesde: null });

  function nuevaSala(codigo) {
    const sala = {
      codigo,
      juego: new Ajedrez(),
      partida: 1, // aumenta con cada revancha
      asientos: { w: asientoVacio(), b: asientoVacio() },
      espectadores: new Set(),
      fin: null, // null mientras se juega; luego { tipo, ganador }
      ofertaTablas: null, // 'w' o 'b' si alguien ofreció tablas
      revancha: { w: false, b: false },
      ultimaActividad: Date.now(),
    };
    salas.set(codigo, sala);
    return sala;
  }

  const ambosSentados = (sala) => Boolean(sala.asientos.w.hashToken && sala.asientos.b.hashToken);

  function contexto(socket) {
    const sala = socket.datos.sala ? salas.get(socket.datos.sala) : null;
    return { sala, color: sala ? socket.datos.color : null };
  }

  function participantes(sala) {
    const lista = [...sala.espectadores];
    for (const color of ['w', 'b']) if (sala.asientos[color].socket) lista.push(sala.asientos[color].socket);
    return lista;
  }

  // Respaldo firmado: con él, un jugador puede reconstruir la partida si el servidor se reinició.
  // La firma (HMAC) impide que alguien lo modifique: solo el servidor conoce el SECRETO.
  function crearRespaldo(sala) {
    const datos = JSON.stringify({
      v: 1,
      codigo: sala.codigo,
      partida: sala.partida,
      jugadas: sala.juego.historialUCI(),
      hashes: { w: sala.asientos.w.hashToken, b: sala.asientos.b.hashToken },
      nombres: { w: sala.asientos.w.nombre, b: sala.asientos.b.nombre },
      fin: sala.fin,
      ts: Date.now(),
    });
    return { datos, firma: firmar(datos) };
  }

  function estadoPublico(sala) {
    const juego = sala.juego;
    const ahora = Date.now();
    const infoAsiento = (a) => ({
      ocupado: Boolean(a.hashToken),
      conectado: Boolean(a.socket),
      nombre: a.nombre,
      desconectadoHaceMs: a.hashToken && !a.socket && a.desconectadoDesde ? ahora - a.desconectadoDesde : null,
    });
    const ultima = juego.ultimaJugada();
    return {
      tipo: 'estado',
      codigo: sala.codigo,
      partida: sala.partida,
      fen: juego.fen(),
      turno: juego.turno(),
      numJugadas: juego.historial().length,
      jugadas: juego.historial(),
      uci: juego.historialUCI(),
      ultima: ultima ? { desde: ultima.desde, hasta: ultima.hasta } : null,
      enJaque: juego.enJaque(),
      fin: sala.fin,
      ofertaTablas: sala.ofertaTablas,
      revancha: sala.revancha,
      jugadores: { w: infoAsiento(sala.asientos.w), b: infoAsiento(sala.asientos.b) },
      espectadores: sala.espectadores.size,
      segundosAbandono: config.segundosAbandono,
      respaldo: crearRespaldo(sala),
    };
  }

  // Manda el estado actualizado a TODOS los de la sala.
  function difundir(sala) {
    sala.ultimaActividad = Date.now();
    const texto = JSON.stringify(estadoPublico(sala));
    for (const socket of participantes(sala)) enviar(socket, texto);
  }

  function darBienvenida(socket, sala, extra) {
    const color = socket.datos.color;
    enviar(socket, Object.assign({ tipo: 'bienvenida', codigo: sala.codigo, rol: color ? 'jugador' : 'espectador', color }, extra || {}));
  }

  // Sienta una conexión en un asiento. Si ahí había otra conexión (otra pestaña), la saca.
  function sentar(sala, color, socket) {
    const asiento = sala.asientos[color];
    const anterior = asiento.socket;
    if (anterior && anterior !== socket) {
      anterior.datos.sala = null;
      anterior.datos.color = null;
      enviar(anterior, { tipo: 'reemplazado', texto: 'Abriste esta partida en otra pestaña o dispositivo.' });
      anterior.close(4001, 'Reemplazado');
    }
    asiento.socket = socket;
    asiento.desconectadoDesde = null;
    sala.espectadores.delete(socket);
    socket.datos.sala = sala.codigo;
    socket.datos.color = color;
  }

  // Saca una conexión de su sala (porque se desconectó o porque se fue). Su asiento se queda guardado.
  function salirDeSala(socket) {
    const { sala, color } = contexto(socket);
    socket.datos.sala = null;
    socket.datos.color = null;
    if (!sala) return;
    sala.espectadores.delete(socket);
    if (color && sala.asientos[color].socket === socket) {
      sala.asientos[color].socket = null;
      sala.asientos[color].desconectadoDesde = Date.now();
      log(`Sala ${sala.codigo}: ${nombreColor(color)} se desconectó`);
    }
    difundir(sala);
  }

  function entrarASala(socket, sala, token, nombre) {
    // Ya está sentado en esta sala: solo le reenviamos todo.
    if (socket.datos.sala === sala.codigo && socket.datos.color) {
      darBienvenida(socket, sala);
      return difundir(sala);
    }
    if (socket.datos.sala) salirDeSala(socket);

    const hashRecibido = typeof token === 'string' && token ? hash(token) : null;

    // 1) ¿Es un jugador que regresa? (trae el token de su asiento)
    for (const color of ['w', 'b']) {
      if (hashRecibido && sala.asientos[color].hashToken === hashRecibido) {
        sentar(sala, color, socket);
        log(`Sala ${sala.codigo}: ${nombreColor(color)} conectado`);
        darBienvenida(socket, sala);
        return difundir(sala);
      }
    }
    // 2) ¿Hay un asiento libre? Entonces es el rival que llega por primera vez.
    for (const color of ['w', 'b']) {
      if (!sala.asientos[color].hashToken) {
        const token = nuevoToken();
        sala.asientos[color].hashToken = hash(token);
        sala.asientos[color].nombre = limpiarNombre(nombre);
        sentar(sala, color, socket);
        log(`Sala ${sala.codigo}: llegó el rival (${nombreColor(color)})`);
        darBienvenida(socket, sala, { token });
        return difundir(sala);
      }
    }
    // 3) Si los dos asientos ya tienen dueño, entra como espectador.
    sala.espectadores.add(socket);
    socket.datos.sala = sala.codigo;
    socket.datos.color = null;
    darBienvenida(socket, sala);
    difundir(sala);
  }

  // ------------------------------------------------------------------
  // Mensajes que pueden mandar los navegadores
  // ------------------------------------------------------------------
  const manejadores = {
    ping(socket, msg) {
      enviar(socket, { tipo: 'pong', t: msg.t });
    },

    crear(socket, msg) {
      if (salas.size >= MAX_SALAS) {
        return enviarError(socket, 'servidor_lleno', 'El servidor tiene demasiadas partidas. Intenta más tarde.');
      }
      if (socket.datos.sala) salirDeSala(socket);
      let color = msg.color;
      if (color !== 'w' && color !== 'b') color = crypto.randomInt(2) === 0 ? 'w' : 'b';
      const sala = nuevaSala(nuevoCodigo());
      const token = nuevoToken();
      sala.asientos[color].hashToken = hash(token);
      sala.asientos[color].nombre = limpiarNombre(msg.nombre);
      sentar(sala, color, socket);
      log(`Sala ${sala.codigo} creada (el creador juega con ${nombreColor(color)})`);
      darBienvenida(socket, sala, { token });
      difundir(sala);
    },

    unirse(socket, msg) {
      const sala = salas.get(limpiarCodigo(msg.codigo));
      if (!sala) return enviarError(socket, 'sala_no_existe', 'No existe una partida con ese código.');
      entrarASala(socket, sala, msg.token, msg.nombre);
    },

    // Reconstruye una partida desde un respaldo firmado (cuando el servidor se reinició).
    restaurar(socket, msg) {
      const invalido = (texto) => enviarError(socket, 'respaldo_invalido', texto);
      const r = msg.respaldo;
      if (!r || !firmaValida(r.datos, r.firma)) return invalido('No se pudo recuperar la partida: el respaldo no es válido.');
      let datos;
      try {
        datos = JSON.parse(r.datos);
      } catch (e) {
        return invalido('No se pudo recuperar la partida: el respaldo está dañado.');
      }
      if (datos.v !== 1 || !Array.isArray(datos.jugadas) || Date.now() - datos.ts > DIAS_VALIDEZ_RESPALDO * 864e5) {
        return invalido('El respaldo de la partida ya caducó.');
      }
      const hashRecibido = typeof msg.token === 'string' && msg.token ? hash(msg.token) : null;
      if (!hashRecibido || (hashRecibido !== datos.hashes.w && hashRecibido !== datos.hashes.b)) {
        return invalido('Solo un jugador de la partida puede recuperarla.');
      }

      const codigo = limpiarCodigo(datos.codigo);
      let sala = salas.get(codigo);
      if (sala) {
        // Otro jugador ya la recuperó. Si este respaldo trae jugadas más nuevas, se agregan.
        const mismaPartida =
          sala.partida === datos.partida &&
          sala.asientos.w.hashToken === datos.hashes.w &&
          sala.asientos.b.hashToken === datos.hashes.b;
        if (!mismaPartida) return invalido('Ese código ya lo usa otra partida.');
        const actuales = sala.juego.historialUCI();
        const mismoInicio = actuales.every((uci, k) => datos.jugadas[k] === uci);
        if (mismoInicio && datos.jugadas.length > actuales.length) {
          for (const uci of datos.jugadas.slice(actuales.length)) {
            if (!sala.juego.mover(desdeUCI(uci))) break;
          }
        }
        if (!sala.fin) sala.fin = datos.fin || sala.juego.resultado();
      } else {
        if (salas.size >= MAX_SALAS) return enviarError(socket, 'servidor_lleno', 'El servidor tiene demasiadas partidas.');
        sala = nuevaSala(codigo);
        for (const uci of datos.jugadas) {
          if (!sala.juego.mover(desdeUCI(uci))) {
            salas.delete(codigo);
            return invalido('No se pudo recuperar la partida: las jugadas no son válidas.');
          }
        }
        sala.partida = datos.partida;
        for (const color of ['w', 'b']) {
          const asiento = sala.asientos[color];
          asiento.hashToken = datos.hashes[color] || null;
          asiento.nombre = limpiarNombre(datos.nombres && datos.nombres[color]);
          if (asiento.hashToken) asiento.desconectadoDesde = Date.now();
        }
        sala.fin = datos.fin || sala.juego.resultado();
        log(`Sala ${codigo} recuperada desde un respaldo (${datos.jugadas.length} jugadas)`);
      }
      entrarASala(socket, sala, msg.token);
    },

    mover(socket, msg) {
      const { sala, color } = contexto(socket);
      const rechazar = (motivo) => {
        enviar(socket, { tipo: 'rechazada', motivo, texto: MOTIVOS_RECHAZO[motivo] });
        if (sala) enviar(socket, estadoPublico(sala)); // y le mandamos el tablero correcto
      };
      if (!sala || !color) return rechazar('no_eres_jugador');
      if (sala.fin) return rechazar('partida_terminada');
      if (!ambosSentados(sala)) return rechazar('esperando_rival');
      if (sala.juego.turno() !== color) return rechazar('no_es_tu_turno');
      // El cliente dice cuántas jugadas llevaba la partida cuando movió. Si no coincide,
      // movió sobre un tablero viejo (por ejemplo, un mensaje que llegó muy tarde).
      if (msg.numJugadas !== sala.juego.historial().length) return rechazar('desactualizada');

      const jugada = sala.juego.mover({ desde: msg.desde, hasta: msg.hasta, coronacion: msg.coronacion });
      if (!jugada) return rechazar('ilegal');

      if (sala.ofertaTablas && sala.ofertaTablas !== color) sala.ofertaTablas = null; // mover = no aceptar las tablas
      sala.fin = sala.juego.resultado();
      log(`Sala ${sala.codigo}: ${jugada.san}${sala.fin ? ' (fin: ' + sala.fin.tipo + ')' : ''}`);
      difundir(sala);
    },

    rendirse(socket) {
      const { sala, color } = contexto(socket);
      if (!sala || !color || sala.fin || !ambosSentados(sala)) return aviso(socket, 'Ahora no te puedes rendir.');
      sala.fin = { tipo: 'rendicion', ganador: contrario(color) };
      log(`Sala ${sala.codigo}: ${nombreColor(color)} se rindió`);
      difundir(sala);
    },

    ofrecer_tablas(socket) {
      const { sala, color } = contexto(socket);
      if (!sala || !color || sala.fin || !ambosSentados(sala)) return aviso(socket, 'Ahora no se pueden ofrecer tablas.');
      if (sala.ofertaTablas === contrario(color)) {
        sala.fin = { tipo: 'acuerdo', ganador: null }; // los dos las ofrecieron: son tablas
      } else {
        sala.ofertaTablas = color;
      }
      difundir(sala);
    },

    responder_tablas(socket, msg) {
      const { sala, color } = contexto(socket);
      if (!sala || !color || sala.fin || sala.ofertaTablas !== contrario(color)) {
        return aviso(socket, 'No hay una oferta de tablas que responder.');
      }
      if (msg.acepta === true) sala.fin = { tipo: 'acuerdo', ganador: null };
      sala.ofertaTablas = null;
      difundir(sala);
    },

    reclamar_abandono(socket) {
      const { sala, color } = contexto(socket);
      if (!sala || !color || sala.fin) return aviso(socket, 'Ahora no se puede reclamar la victoria.');
      const rival = sala.asientos[contrario(color)];
      if (!rival.hashToken || rival.socket || !rival.desconectadoDesde) return aviso(socket, 'Tu rival está conectado.');
      const faltanMs = config.segundosAbandono * 1000 - (Date.now() - rival.desconectadoDesde);
      if (faltanMs > 0) return aviso(socket, `Espera ${Math.ceil(faltanMs / 1000)} segundos más.`);
      sala.fin = { tipo: 'abandono', ganador: color };
      log(`Sala ${sala.codigo}: victoria por abandono para ${nombreColor(color)}`);
      difundir(sala);
    },

    revancha(socket) {
      const { sala, color } = contexto(socket);
      if (!sala || !color || !sala.fin) return aviso(socket, 'La revancha se pide cuando termina la partida.');
      sala.revancha[color] = true;
      if (sala.revancha.w && sala.revancha.b) {
        // Los dos aceptaron: nueva partida con los colores cambiados.
        const { w, b } = sala.asientos;
        sala.asientos = { w: b, b: w };
        for (const c of ['w', 'b']) if (sala.asientos[c].socket) sala.asientos[c].socket.datos.color = c;
        sala.juego = new Ajedrez();
        sala.partida += 1;
        sala.fin = null;
        sala.ofertaTablas = null;
        sala.revancha = { w: false, b: false };
        for (const c of ['w', 'b']) if (sala.asientos[c].socket) darBienvenida(sala.asientos[c].socket, sala, { revancha: true });
        log(`Sala ${sala.codigo}: revancha (partida ${sala.partida})`);
      }
      difundir(sala);
    },

    salir(socket) {
      salirDeSala(socket);
      enviar(socket, { tipo: 'salida' });
    },
  };

  function alRecibir(socket, datos, esBinario) {
    socket.datos.vivo = true;

    // Límite simple para que nadie sature el servidor
    const ahora = Date.now();
    if (ahora - socket.datos.ventana > 10000) {
      socket.datos.ventana = ahora;
      socket.datos.cuenta = 0;
    }
    if (++socket.datos.cuenta > MAX_MENSAJES_POR_10S) {
      enviarError(socket, 'demasiados_mensajes', 'Se mandaron demasiados mensajes. Recarga la página.');
      return socket.close(4008, 'Demasiados mensajes');
    }

    let msg = null;
    if (!esBinario) {
      try {
        msg = JSON.parse(datos.toString('utf8'));
      } catch (e) {
        msg = null;
      }
    }
    const valido = msg && typeof msg === 'object' && typeof msg.tipo === 'string' &&
      Object.prototype.hasOwnProperty.call(manejadores, msg.tipo);
    if (!valido) return enviarError(socket, 'mensaje_invalido', 'El servidor no entendió el mensaje.');

    try {
      manejadores[msg.tipo](socket, msg);
    } catch (e) {
      log('Error al procesar un mensaje:', e);
      enviarError(socket, 'error_interno', 'Ocurrió un error en el servidor.');
    }
  }

  function origenPermitido(req) {
    if (!config.origenes.length) return true;
    const origen = String(req.headers.origin || '').replace(/\/+$/, '');
    if (config.origenes.includes(origen)) return true;
    try {
      return new URL(origen).host === req.headers.host; // la página servida por este mismo servidor
    } catch (e) {
      return false;
    }
  }

  function alConectar(socket, req) {
    socket.datos = { sala: null, color: null, vivo: true, ventana: Date.now(), cuenta: 0 };
    socket.on('error', () => {}); // el evento 'close' llega después y ahí se limpia todo
    if (!origenPermitido(req)) {
      log('Conexión rechazada: origen no permitido →', req.headers.origin);
      enviarError(socket, 'origen_no_permitido', 'Este sitio no tiene permiso para usar el servidor. Revisa ORIGENES_PERMITIDOS.');
      return socket.close(4003, 'Origen no permitido');
    }
    socket.on('message', (datos, esBinario) => alRecibir(socket, datos, esBinario));
    socket.on('pong', () => {
      socket.datos.vivo = true;
    });
    socket.on('close', () => salirDeSala(socket));
    enviar(socket, { tipo: 'hola', version: VERSION_PROTOCOLO });
  }

  // ------------------------------------------------------------------
  // Servidor HTTP: archivos de public/ y /salud
  // ------------------------------------------------------------------
  function manejarHTTP(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://servidor');
    } catch (e) {
      res.writeHead(400);
      return res.end();
    }

    if (url.pathname === '/salud') {
      res.writeHead(200, { 'Content-Type': TIPOS_ARCHIVO['.json'], 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({ ok: true, salas: salas.size, conexiones: wss.clients.size, version: VERSION_PROTOCOLO }));
    }

    // Cuando la página la sirve este mismo servidor, se conecta a sí mismo
    // (en Hostinger, en cambio, se usa el archivo public/config.js).
    if (url.pathname === '/config.js') {
      res.writeHead(200, { 'Content-Type': TIPOS_ARCHIVO['.js'], 'Cache-Control': 'no-store' });
      return res.end('// Generado por el servidor: la página se conecta a este mismo servidor.\nwindow.CONFIG_AJEDREZ = { servidor: "", mismoServidor: true };\n');
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      return res.end();
    }

    let ruta;
    try {
      ruta = decodeURIComponent(url.pathname);
    } catch (e) {
      res.writeHead(400);
      return res.end();
    }
    if (ruta.endsWith('/')) ruta += 'index.html';
    const archivo = path.join(CARPETA_PUBLICA, path.normalize(ruta));
    if (!archivo.startsWith(CARPETA_PUBLICA + path.sep) || ruta.includes('\0')) {
      res.writeHead(403);
      return res.end('Prohibido');
    }
    fs.readFile(archivo, (err, contenido) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': TIPOS_ARCHIVO['.txt'] });
        return res.end('No encontrado');
      }
      const tipo = TIPOS_ARCHIVO[path.extname(archivo).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': tipo, 'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : contenido);
    });
  }

  const servidorHttp = http.createServer(manejarHTTP);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 });

  // Aquí llega el "saludo" (handshake) de WebSocket: una petición HTTP con el
  // encabezado "Upgrade: websocket". La librería ws responde "101 Switching Protocols"
  // y desde ese momento la conexión queda abierta en los dos sentidos.
  servidorHttp.on('upgrade', (req, socketTcp, cabeza) => {
    wss.handleUpgrade(req, socketTcp, cabeza, (socket) => wss.emit('connection', socket, req));
  });
  wss.on('connection', alConectar);

  // Latido: cada pocos segundos le mandamos un "ping" a cada navegador. Si no contestó
  // el anterior, damos la conexión por muerta (por ejemplo, se le fue el internet sin avisar).
  const latido = setInterval(() => {
    for (const socket of wss.clients) {
      if (!socket.datos) continue;
      if (!socket.datos.vivo) {
        socket.terminate(); // dispara 'close' → el rival recibe "tu rival se desconectó"
        continue;
      }
      socket.datos.vivo = false;
      try {
        socket.ping();
      } catch (e) {
        /* la conexión ya se estaba cerrando */
      }
      enviar(socket, { tipo: 'latido' }); // para que el navegador sepa que el servidor sigue vivo
    }
  }, config.intervaloLatidoMs);

  // Limpieza: borra salas vacías que llevan horas sin actividad.
  const limpieza = setInterval(() => {
    const limite = Date.now() - config.horasLimpieza * 3600 * 1000;
    for (const [codigo, sala] of salas) {
      if (participantes(sala).length === 0 && sala.ultimaActividad < limite) {
        salas.delete(codigo);
        log(`Sala ${codigo} eliminada por inactividad`);
      }
    }
  }, 10 * 60 * 1000);
  limpieza.unref();

  function escuchar() {
    return new Promise((resolve, reject) => {
      servidorHttp.once('error', reject);
      servidorHttp.listen(config.puerto, () => {
        const puerto = servidorHttp.address().port;
        log(`Servidor de ajedrez listo en el puerto ${puerto}`);
        resolve(puerto);
      });
    });
  }

  // Cierre ordenado: avisa a los navegadores (código 1012 = "el servidor se reinicia")
  // para que se reconecten solos en cuanto vuelva.
  function cerrar() {
    clearInterval(latido);
    clearInterval(limpieza);
    for (const socket of wss.clients) socket.close(1012, 'El servidor se está reiniciando');
    return new Promise((resolve) => {
      wss.close();
      servidorHttp.close(() => resolve());
      if (servidorHttp.closeAllConnections) servidorHttp.closeAllConnections();
      setTimeout(resolve, 1500).unref();
    });
  }

  // Cierre de golpe (solo para las pruebas): simula que el servidor "se cae".
  function caer() {
    clearInterval(latido);
    clearInterval(limpieza);
    for (const socket of wss.clients) socket.terminate();
    wss.close();
    if (servidorHttp.closeAllConnections) servidorHttp.closeAllConnections();
    return new Promise((resolve) => servidorHttp.close(() => resolve()));
  }

  return { escuchar, cerrar, caer, salas, config };
}

// Si este archivo se ejecuta directamente (npm start), arranca el servidor.
if (require.main === module) {
  const servidor = crearServidor();
  servidor.escuchar().catch((e) => {
    console.error('No se pudo iniciar el servidor:', e.message);
    process.exit(1);
  });
  const apagar = () => {
    console.log('Apagando el servidor…');
    servidor.cerrar().then(() => process.exit(0));
  };
  process.on('SIGTERM', apagar);
  process.on('SIGINT', apagar);
}

module.exports = { crearServidor };
