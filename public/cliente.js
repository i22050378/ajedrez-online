/*
 * cliente.js — La parte del juego que corre en el navegador.
 *
 * Se conecta al servidor por WebSocket, dibuja el tablero y manda tus jugadas.
 *
 * La regla más importante: el navegador NUNCA da una jugada por hecha.
 * Cuando mueves, la jugada queda "pendiente" hasta que el servidor la confirma.
 * Si en ese momento se va el internet, la jugada se deshace y, al reconectar,
 * se muestra el tablero real que tiene el servidor. Por eso, si a ti se te va
 * el internet y mueves, tu rival nunca ve esa jugada.
 */
(function () {
  'use strict';

  const { Ajedrez, FEN_INICIAL } = window.Reglas;

  // ---------------------------------------------------------------
  // Ajustes
  // ---------------------------------------------------------------
  const VERSION_PROTOCOLO = 1;
  const ESPERA_CONFIRMACION_MS = 6000; // si el servidor no confirma tu jugada en este tiempo, la conexión se da por perdida
  const SILENCIO_MAXIMO_MS = 15000; // el servidor manda un latido cada 5 s; si no llega nada en 15 s, la conexión murió
  const INTERVALO_PING_MS = 10000;
  const ESPERA_MAXIMA_RECONEXION_MS = 15000;
  const LIMITE_APERTURA_MS = 10000; // tiempo máximo para que una conexión nueva se abra

  const GLIFOS = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
  const NOMBRES_PIEZA = { k: ['rey', 'o'], q: ['dama', 'a'], r: ['torre', 'a'], b: ['alfil', 'o'], n: ['caballo', 'o'], p: ['peón', 'o'] };
  const LETRAS_ES = { K: 'R', Q: 'D', R: 'T', B: 'A', N: 'C' }; // notación en español

  // ---------------------------------------------------------------
  // Guardado en el navegador (localStorage). Si no está disponible
  // (por ejemplo, en algunos modos privados), el juego sigue funcionando.
  // ---------------------------------------------------------------
  const guardado = {
    leer(clave) {
      try {
        return JSON.parse(localStorage.getItem('ajedrez.' + clave));
      } catch (e) {
        return null;
      }
    },
    escribir(clave, valor) {
      try {
        localStorage.setItem('ajedrez.' + clave, JSON.stringify(valor));
      } catch (e) {
        /* sin espacio o sin permiso: no pasa nada */
      }
    },
    borrar(clave) {
      try {
        localStorage.removeItem('ajedrez.' + clave);
      } catch (e) {
        /* nada */
      }
    },
  };

  // ---------------------------------------------------------------
  // Estado del cliente
  // ---------------------------------------------------------------
  const yo = { nombre: guardado.leer('nombre') || '', codigo: null, rol: null, color: null };
  let estado = null; // último estado OFICIAL recibido del servidor
  let juego = null; // reglas con la posición oficial (para saber las jugadas legales)
  let pendiente = null; // jugada enviada que el servidor todavía no confirma
  let jugadaPerdida = null; // jugada que estaba pendiente cuando se cortó la conexión
  let seleccion = null; // casilla seleccionada
  let coronando = null; // { desde, hasta } mientras se elige la pieza de coronación
  let confirmandoRendicion = false;
  let intentoRestaurar = false;
  let desconectadoDesde = { w: null, b: null }; // hora local en que se desconectó cada jugador
  let latencia = null;

  const conexion = {
    socket: null,
    estado: 'desconectado', // 'conectando' | 'conectado' | 'desconectado' | 'detenido'
    motivo: null, // por qué se detuvo (si estado es 'detenido')
    intentos: 0,
    siguienteIntento: 0,
    temporizador: null,
    ultimoMensaje: 0,
  };

  // ---------------------------------------------------------------
  // Utilidades
  // ---------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const contrario = (color) => (color === 'w' ? 'b' : 'w');
  const textoColor = (color) => (color === 'w' ? 'blancas' : 'negras');
  const sanEs = (san) => String(san || '').replace(/^[KQRBN]/, (l) => LETRAS_ES[l]).replace(/=([QRBN])/, (_, l) => '=' + LETRAS_ES[l]);
  const limpiarCodigo = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  const ambosSentados = () => Boolean(estado && estado.jugadores.w.ocupado && estado.jugadores.b.ocupado);
  const soyJugador = () => yo.rol === 'jugador' && Boolean(yo.color);

  function nombreDe(color) {
    const info = estado && estado.jugadores[color];
    return (info && info.nombre) || (color === 'w' ? 'Blancas' : 'Negras');
  }

  function segundosDesde(momento) {
    return momento ? Math.max(0, Math.floor((Date.now() - momento) / 1000)) : 0;
  }

  function describirPieza(p) {
    if (!p) return 'vacía';
    const [nombre, terminacion] = NOMBRES_PIEZA[p.toLowerCase()];
    return nombre + ' ' + (p === p.toUpperCase() ? 'blanc' : 'negr') + terminacion;
  }

  function crear(etiqueta, clase, texto) {
    const el = document.createElement(etiqueta);
    if (clase) el.className = clase;
    if (texto !== undefined) el.textContent = texto;
    return el;
  }

  // ---------------------------------------------------------------
  // Conexión WebSocket
  // ---------------------------------------------------------------
  function urlDelServidor() {
    const conf = window.CONFIG_AJEDREZ || {};
    if (conf.mismoServidor) {
      // La página la está sirviendo el propio servidor (npm start o Render).
      return { url: (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host };
    }
    const url = String(conf.servidor || '').trim();
    if (!url || url.includes('TU-SERVICIO')) return { error: 'config' };
    if (!/^wss?:\/\/[^/\s]+/.test(url)) return { error: 'formato' };
    if (location.protocol === 'https:' && url.startsWith('ws://')) return { error: 'inseguro' };
    return { url };
  }

  function conectar() {
    clearTimeout(conexion.temporizador);
    if (conexion.estado === 'detenido' || conexion.socket) return;
    const destino = urlDelServidor();
    if (destino.error) return detener(destino.error);

    let socket;
    try {
      socket = new WebSocket(destino.url);
    } catch (e) {
      return detener('formato');
    }
    conexion.socket = socket;
    conexion.estado = 'conectando';
    intentoRestaurar = false;

    const limite = setTimeout(() => {
      if (socket === conexion.socket && socket.readyState === WebSocket.CONNECTING) cortarConexion();
    }, LIMITE_APERTURA_MS);

    socket.onopen = () => {
      clearTimeout(limite);
      conexion.ultimoMensaje = Date.now();
    };
    socket.onmessage = (evento) => {
      if (socket !== conexion.socket) return;
      conexion.ultimoMensaje = Date.now();
      let mensaje;
      try {
        mensaje = JSON.parse(evento.data);
      } catch (e) {
        return;
      }
      manejarMensaje(mensaje);
    };
    socket.onclose = (evento) => {
      clearTimeout(limite);
      if (socket !== conexion.socket) return;
      conexion.socket = null;
      alDesconectar(evento.code);
    };
    socket.onerror = () => {
      /* después siempre llega onclose */
    };
    pintarTodo();
  }

  // Corta la conexión actual SIN esperar a que el servidor conteste
  // (cuando no hay internet, esa respuesta nunca llegaría).
  function cortarConexion() {
    const socket = conexion.socket;
    if (!socket) return;
    conexion.socket = null;
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    try {
      socket.close();
    } catch (e) {
      /* nada */
    }
    alDesconectar(1006);
  }

  function alDesconectar(codigo) {
    const estabaConectado = conexion.estado === 'conectado';
    if (pendiente) {
      jugadaPerdida = pendiente; // la jugada se deshace: solo cuenta si el servidor la registró
      pendiente = null;
    }
    seleccion = null;
    coronando = null;
    if (codigo === 4001) return detener('reemplazado');
    if (codigo === 4003) return detener('origen');
    if (codigo === 4008) return detener('demasiados');
    conexion.estado = 'desconectado';
    if (estabaConectado && jugadaPerdida) {
      avisar(`Se cortó la conexión mientras se enviaba tu jugada ${sanEs(jugadaPerdida.san)}. Al reconectar verás si llegó al servidor.`, 'alerta');
    } else if (estabaConectado) {
      avisar('Se perdió la conexión con el servidor. Reconectando…', 'alerta');
    }
    programarReconexion(false);
    pintarTodo();
  }

  function programarReconexion(inmediata) {
    clearTimeout(conexion.temporizador);
    if (conexion.estado === 'detenido') return;
    const espera = inmediata ? 0 : Math.min(ESPERA_MAXIMA_RECONEXION_MS, 1000 * 2 ** Math.min(conexion.intentos, 4)) + Math.random() * 400;
    conexion.intentos++;
    conexion.siguienteIntento = Date.now() + espera;
    conexion.temporizador = setTimeout(conectar, espera);
  }

  function detener(motivo) {
    clearTimeout(conexion.temporizador);
    const socket = conexion.socket;
    conexion.socket = null;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      try {
        socket.close();
      } catch (e) {
        /* nada */
      }
    }
    if (pendiente) {
      jugadaPerdida = pendiente;
      pendiente = null;
    }
    conexion.estado = 'detenido';
    conexion.motivo = motivo;
    pintarTodo();
  }

  function reanudar() {
    conexion.estado = 'desconectado';
    conexion.motivo = null;
    conexion.intentos = 0;
    conectar();
  }

  function enviar(mensaje) {
    const socket = conexion.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || conexion.estado !== 'conectado') return false;
    try {
      socket.send(JSON.stringify(mensaje));
      return true;
    } catch (e) {
      return false;
    }
  }

  // ---------------------------------------------------------------
  // Mensajes del servidor
  // ---------------------------------------------------------------
  function manejarMensaje(m) {
    switch (m.tipo) {
      case 'hola':
        return alSaludar(m);
      case 'bienvenida':
        return alEntrar(m);
      case 'estado':
        return alRecibirEstado(m);
      case 'rechazada':
        pendiente = null;
        avisar(m.texto || 'El servidor rechazó la jugada.', 'alerta');
        return pintarTodo();
      case 'error':
        return alRecibirError(m);
      case 'aviso':
        return avisar(m.texto, 'alerta');
      case 'reemplazado':
        return detener('reemplazado');
      case 'pong':
        latencia = Date.now() - m.t;
        return pintarConexion();
      default:
        return; // 'latido' y 'salida' solo sirven para saber que la conexión sigue viva
    }
  }

  function alSaludar(m) {
    if (m.version !== VERSION_PROTOCOLO) return detener('version');
    conexion.estado = 'conectado';
    conexion.intentos = 0;
    if (yo.codigo) {
      enviar({ tipo: 'unirse', codigo: yo.codigo, token: guardado.leer('token.' + yo.codigo), nombre: yo.nombre });
    }
    pintarTodo();
  }

  function alEntrar(m) {
    const esRevancha = Boolean(m.revancha) && yo.codigo === m.codigo;
    yo.codigo = m.codigo;
    yo.rol = m.rol;
    yo.color = m.color || null;
    if (m.token) guardado.escribir('token.' + m.codigo, m.token);
    if (m.rol === 'jugador') guardado.escribir('ultimaSala', m.codigo);
    ponerCodigoEnUrl(m.codigo);
    if (esRevancha) {
      pendiente = null;
      jugadaPerdida = null;
      avisar(`¡Revancha! Ahora juegas con ${textoColor(yo.color)}.`);
    }
    mostrarPantalla('sala');
    pintarTodo();
  }

  function alRecibirEstado(m) {
    if (m.codigo !== yo.codigo) return;
    const anterior = estado && estado.partida === m.partida ? estado : null;
    estado = m;
    juego = new Ajedrez(m.fen);
    if (m.respaldo && soyJugador()) guardado.escribir('respaldo.' + m.codigo, m.respaldo);

    for (const color of ['w', 'b']) {
      const info = m.jugadores[color];
      desconectadoDesde[color] = info.desconectadoHaceMs === null ? null : Date.now() - info.desconectadoHaceMs;
    }

    // ¿Ya se resolvió la jugada que estaba esperando confirmación?
    if (pendiente && (m.numJugadas !== pendiente.numJugadas || m.fin)) pendiente = null;

    // ¿Volvimos después de que se cortó la conexión con una jugada en el aire?
    if (jugadaPerdida) {
      const registrada = m.uci[jugadaPerdida.numJugadas] === jugadaPerdida.uci;
      if (registrada) {
        avisar(`Tu jugada ${sanEs(jugadaPerdida.san)} sí llegó al servidor antes de que se cortara la conexión.`);
      } else {
        avisar(`Tu jugada ${sanEs(jugadaPerdida.san)} no llegó al servidor, así que tu rival nunca la vio. Hazla de nuevo.`, 'alerta');
      }
      jugadaPerdida = null;
    }

    if (anterior) avisarCambios(anterior, m);
    if (seleccion && !puedoMover()) seleccion = null;
    if (m.fin || !soyJugador()) confirmandoRendicion = false;
    pintarTodo();
  }

  function avisarCambios(antes, ahora) {
    if (!soyJugador()) return;
    const rival = contrario(yo.color);
    const a = antes.jugadores[rival];
    const b = ahora.jugadores[rival];
    if (!a.ocupado && b.ocupado) avisar(`Llegó ${nombreDe(rival)}. ¡A jugar!`);
    else if (a.conectado && !b.conectado) avisar(`${nombreDe(rival)} perdió la conexión. Esperando a que vuelva.`, 'alerta');
    else if (a.ocupado && !a.conectado && b.conectado) avisar(`${nombreDe(rival)} volvió.`);
    if (ahora.ofertaTablas === rival && antes.ofertaTablas !== rival) avisar(`${nombreDe(rival)} te ofrece tablas.`);
    if (antes.ofertaTablas === yo.color && !ahora.ofertaTablas && !ahora.fin) avisar(`${nombreDe(rival)} no aceptó las tablas.`);
    if (ahora.revancha[rival] && !antes.revancha[rival] && !ahora.revancha[yo.color]) avisar(`${nombreDe(rival)} quiere la revancha.`);
  }

  function alRecibirError(m) {
    switch (m.codigo) {
      case 'sala_no_existe': {
        // ¿El servidor se reinició? Si tenemos un respaldo firmado, intentamos recuperar la partida.
        const respaldo = guardado.leer('respaldo.' + yo.codigo);
        const token = guardado.leer('token.' + yo.codigo);
        if (respaldo && token && !intentoRestaurar) {
          intentoRestaurar = true;
          enviar({ tipo: 'restaurar', respaldo, token });
          return;
        }
        return volverAlInicio(`No existe una partida con el código ${yo.codigo || ''}. Revisa el código o crea una partida nueva.`);
      }
      case 'respaldo_invalido':
        guardado.borrar('respaldo.' + yo.codigo);
        return volverAlInicio(m.texto + ' Crea una partida nueva.');
      case 'origen_no_permitido':
        return detener('origen');
      case 'demasiados_mensajes':
        return detener('demasiados');
      default:
        avisar(m.texto || 'Ocurrió un error en el servidor.', 'error');
    }
  }

  // ---------------------------------------------------------------
  // Acciones del jugador
  // ---------------------------------------------------------------
  function puedoMover() {
    return (
      conexion.estado === 'conectado' &&
      Boolean(estado) &&
      soyJugador() &&
      !estado.fin &&
      !pendiente &&
      ambosSentados() &&
      estado.turno === yo.color
    );
  }

  function alTocarCasilla(casilla) {
    if (!puedoMover()) {
      if (seleccion) {
        seleccion = null;
        pintarTablero();
      }
      return;
    }
    if (seleccion && casilla !== seleccion) {
      const opciones = juego.movimientos({ casilla: seleccion }).filter((m) => m.hasta === casilla);
      if (opciones.length) {
        if (opciones[0].coronacion) {
          coronando = { desde: seleccion, hasta: casilla };
          return pintarTablero();
        }
        return mover(seleccion, casilla, null);
      }
    }
    const pieza = juego.pieza(casilla);
    const esMia = pieza && (pieza === pieza.toUpperCase() ? 'w' : 'b') === yo.color;
    seleccion = casilla !== seleccion && esMia && juego.movimientos({ casilla }).length ? casilla : null;
    pintarTablero();
  }

  function mover(desde, hasta, coronacion) {
    seleccion = null;
    coronando = null;
    const prueba = new Ajedrez(estado.fen);
    const jugada = prueba.mover({ desde, hasta, coronacion });
    if (!jugada) return pintarTodo();
    pendiente = {
      desde,
      hasta,
      san: jugada.san,
      uci: jugada.uci,
      numJugadas: estado.numJugadas,
      fenDespues: prueba.fen(),
      enviadoEn: Date.now(),
    };
    const enviado = enviar({ tipo: 'mover', desde, hasta, coronacion: coronacion || undefined, numJugadas: estado.numJugadas });
    if (!enviado) cortarConexion(); // la conexión ya no servía: se deshace la jugada
    pintarTodo();
  }

  function crearPartida(evento) {
    evento.preventDefault();
    guardarNombre();
    const color = (document.querySelector('input[name="color"]:checked') || {}).value || 'azar';
    if (!enviar({ tipo: 'crear', color, nombre: yo.nombre })) return mostrarErrorInicio('No hay conexión con el servidor. Espera a que se conecte.');
    mostrarErrorInicio('');
  }

  function unirseAPartida(evento) {
    evento.preventDefault();
    guardarNombre();
    const codigo = limpiarCodigo($('codigo').value);
    if (codigo.length < 4) return mostrarErrorInicio('Escribe el código que te pasó tu rival (6 letras y números).');
    entrarASala(codigo);
  }

  function entrarASala(codigo) {
    yo.codigo = codigo;
    estado = null;
    juego = null;
    mostrarErrorInicio('');
    mostrarPantalla('sala');
    if (conexion.estado === 'conectado') {
      enviar({ tipo: 'unirse', codigo, token: guardado.leer('token.' + codigo), nombre: yo.nombre });
    }
    pintarTodo();
  }

  function guardarNombre() {
    const nombre = $('nombre').value.replace(/[<>]/g, '').trim().slice(0, 20);
    yo.nombre = nombre;
    guardado.escribir('nombre', nombre);
  }

  function salir() {
    enviar({ tipo: 'salir' });
    volverAlInicio('');
  }

  function volverAlInicio(mensajeError) {
    yo.codigo = null;
    yo.rol = null;
    yo.color = null;
    estado = null;
    juego = null;
    pendiente = null;
    jugadaPerdida = null;
    seleccion = null;
    coronando = null;
    confirmandoRendicion = false;
    ponerCodigoEnUrl(null);
    mostrarPantalla('inicio');
    mostrarErrorInicio(mensajeError);
    pintarTodo();
  }

  function enlaceDeSala(codigo) {
    if (!/^https?:$/.test(location.protocol)) return null;
    return location.origin + location.pathname + '?sala=' + codigo;
  }

  function ponerCodigoEnUrl(codigo) {
    try {
      history.replaceState(null, '', location.pathname + (codigo ? '?sala=' + codigo : ''));
    } catch (e) {
      /* algunos navegadores no lo permiten en archivos locales */
    }
  }

  async function copiarEnlace() {
    const enlace = enlaceDeSala(yo.codigo) || yo.codigo;
    try {
      await navigator.clipboard.writeText(enlace);
      avisar('Enlace copiado. Pégalo en un mensaje para tu rival.');
    } catch (e) {
      const campo = $('enlace-sala');
      campo.focus();
      campo.select();
      let copiado = false;
      try {
        copiado = document.execCommand('copy');
      } catch (e2) {
        copiado = false;
      }
      avisar(copiado ? 'Enlace copiado.' : 'Selecciona el enlace y cópialo con Ctrl+C.');
    }
  }

  // ---------------------------------------------------------------
  // Dibujo de la página
  // ---------------------------------------------------------------
  const tableros = {}; // casillas del tablero de juego y del tablero de muestra

  function construirTablero(contenedor, interactivo) {
    const casillas = [];
    for (let v = 0; v < 64; v++) {
      const el = crear(interactivo ? 'button' : 'div', 'casilla');
      if (interactivo) {
        el.type = 'button';
        el.addEventListener('click', () => alTocarCasilla(el.dataset.casilla));
      }
      const pieza = crear('span', 'pieza');
      pieza.setAttribute('aria-hidden', 'true');
      const coordFila = crear('span', 'coord fila');
      const coordColumna = crear('span', 'coord columna');
      coordFila.setAttribute('aria-hidden', 'true');
      coordColumna.setAttribute('aria-hidden', 'true');
      el.append(pieza, coordFila, coordColumna);
      contenedor.appendChild(el);
      casillas.push({ el, pieza, coordFila, coordColumna });
    }
    return casillas;
  }

  function pintarCasillas(casillas, opciones) {
    const tablero = opciones.tablero;
    for (let v = 0; v < 64; v++) {
      const filaVisual = Math.floor(v / 8);
      const columnaVisual = v % 8;
      const f = opciones.volteado ? 7 - filaVisual : filaVisual;
      const c = opciones.volteado ? 7 - columnaVisual : columnaVisual;
      const nombre = 'abcdefgh'[c] + (8 - f);
      const p = tablero[f * 8 + c];
      const { el, pieza, coordFila, coordColumna } = casillas[v];

      const clases = ['casilla', (f + c) % 2 === 0 ? 'clara' : 'oscura'];
      if (opciones.ultima && (opciones.ultima.desde === nombre || opciones.ultima.hasta === nombre)) clases.push('ultima');
      if (opciones.seleccion === nombre) clases.push('seleccionada');
      if (opciones.destinos && opciones.destinos.has(nombre)) clases.push(p || opciones.alPaso === nombre ? 'captura' : 'destino');
      if (opciones.jaque === nombre) clases.push('jaque');
      if (opciones.pendiente && opciones.pendiente.hasta === nombre) clases.push('en-espera');
      if (opciones.jugables && opciones.jugables.has(nombre)) clases.push('jugable');
      el.className = clases.join(' ');
      el.dataset.casilla = nombre;

      pieza.textContent = p ? GLIFOS[p.toLowerCase()] + '︎' : '';
      pieza.className = 'pieza' + (p ? (p === p.toUpperCase() ? ' blanca' : ' negra') : '');
      coordFila.textContent = columnaVisual === 0 ? String(8 - f) : '';
      coordColumna.textContent = filaVisual === 7 ? 'abcdefgh'[c] : '';
      if (el.tagName === 'BUTTON') {
        el.setAttribute('aria-label', nombre + ', ' + describirPieza(p) + (clases.includes('destino') || clases.includes('captura') ? ', puedes mover aquí' : ''));
      }
    }
  }

  function pintarTablero() {
    if (!tableros.juego) return;
    const volteado = yo.color === 'b';
    if (!estado) {
      pintarCasillas(tableros.juego, { tablero: new Ajedrez(FEN_INICIAL).tablero(), volteado });
    } else {
      const mostrar = pendiente ? new Ajedrez(pendiente.fenDespues) : juego;
      const jugables = new Set();
      let destinos = null;
      let alPaso = null;
      if (puedoMover()) {
        for (const m of juego.movimientos()) jugables.add(m.desde);
        if (seleccion) {
          const movs = juego.movimientos({ casilla: seleccion });
          destinos = new Set(movs.map((m) => m.hasta));
          const paso = movs.find((m) => m.especial === 'alPaso');
          if (paso) alPaso = paso.hasta;
          destinos.forEach((d) => jugables.add(d));
        }
      }
      pintarCasillas(tableros.juego, {
        tablero: mostrar.tablero(),
        volteado,
        ultima: pendiente ? { desde: pendiente.desde, hasta: pendiente.hasta } : estado.ultima,
        seleccion,
        destinos,
        alPaso,
        jaque: !pendiente && estado.enJaque ? juego.casillaDelRey(juego.turno()) : null,
        pendiente,
        jugables,
      });
    }
    pintarCoronacion();
    pintarCubierta();
  }

  let coronacionPintada = '';
  function pintarCoronacion() {
    const capa = $('coronacion');
    capa.hidden = !coronando;
    const clave = coronando ? coronando.desde + coronando.hasta + yo.color : '';
    if (clave === coronacionPintada) return; // ya está dibujado: no lo reconstruimos cada segundo
    coronacionPintada = clave;
    if (!coronando) return;
    const opciones = $('opciones-coronacion');
    opciones.textContent = '';
    for (const tipo of ['q', 'r', 'b', 'n']) {
      const boton = crear('button', 'opcion-coronacion');
      boton.type = 'button';
      const glifo = crear('span', 'pieza ' + (yo.color === 'w' ? 'blanca' : 'negra'), GLIFOS[tipo] + '︎');
      glifo.setAttribute('aria-hidden', 'true');
      boton.append(glifo);
      boton.setAttribute('aria-label', 'Coronar ' + NOMBRES_PIEZA[tipo][0]);
      boton.addEventListener('click', () => mover(coronando.desde, coronando.hasta, tipo));
      opciones.append(boton);
    }
    opciones.querySelector('button').focus();
  }

  // Mensaje que explica el estado de la conexión (o null si todo está bien).
  function mensajeDeConexion() {
    if (conexion.estado === 'detenido') {
      const motivos = {
        reemplazado: {
          titulo: 'Abriste esta partida en otra pestaña',
          detalle: 'Solo una pestaña puede jugar por ti. Para probar con dos jugadores en la misma computadora, abre el enlace del rival en una ventana de incógnito.',
          boton: ['Jugar en esta pestaña', reanudar],
        },
        origen: {
          titulo: 'El servidor no acepta este sitio',
          detalle: `En Render, agrega ${location.origin} a la variable ORIGENES_PERMITIDOS y vuelve a intentar.`,
          boton: ['Reintentar', reanudar],
        },
        version: {
          titulo: 'Hay una versión nueva del juego',
          detalle: 'Recarga la página para usarla.',
          boton: ['Recargar la página', () => location.reload()],
        },
        config: {
          titulo: 'Falta configurar el servidor',
          detalle: 'Abre config.js y escribe la dirección de tu servicio de Render. Debe empezar con wss://',
        },
        formato: {
          titulo: 'La dirección del servidor no es válida',
          detalle: 'En config.js debe verse así: wss://tu-servicio.onrender.com',
        },
        inseguro: {
          titulo: 'La dirección del servidor debe empezar con wss://',
          detalle: 'Esta página usa https, así que en config.js la dirección debe empezar con wss:// y no con ws://',
        },
        demasiados: {
          titulo: 'Se mandaron demasiados mensajes',
          detalle: 'Recarga la página para seguir jugando.',
          boton: ['Recargar la página', () => location.reload()],
        },
      };
      return motivos[conexion.motivo] || { titulo: 'Sin conexión', detalle: '', boton: ['Reintentar', reanudar] };
    }
    if (conexion.estado === 'conectado') return null;
    if (conexion.estado === 'conectando' || conexion.intentos === 0) {
      return {
        titulo: 'Conectando con el servidor…',
        detalle: conexion.intentos > 1 ? 'Si el servidor estaba dormido, puede tardar hasta un minuto en despertar.' : '',
        cargando: true,
      };
    }
    const faltan = Math.max(0, Math.ceil((conexion.siguienteIntento - Date.now()) / 1000));
    return {
      titulo: navigator.onLine === false ? 'Sin internet' : 'Sin conexión con el servidor',
      detalle: (soyJugador() ? 'Tus jugadas no se pueden enviar hasta que vuelva la conexión. ' : '') + (faltan > 0 ? `Reintentando en ${faltan} s.` : 'Reintentando…'),
      boton: ['Reintentar ahora', () => programarReconexion(true)],
    };
  }

  function pintarCubierta() {
    const capa = $('cubierta');
    let info = yo.codigo ? mensajeDeConexion() : null;
    if (!info && yo.codigo && !estado) info = { titulo: 'Entrando a la partida…', detalle: '', cargando: true };
    capa.hidden = !info;
    if (!info) return;
    $('cubierta-titulo').textContent = info.titulo;
    $('cubierta-detalle').textContent = info.detalle || '';
    $('cubierta-detalle').hidden = !info.detalle;
    const boton = $('cubierta-boton');
    boton.hidden = !info.boton;
    if (info.boton) {
      boton.textContent = info.boton[0];
      boton.onclick = info.boton[1];
    }
    capa.classList.toggle('cargando', Boolean(info.cargando));
  }

  function pintarConexion() {
    const raiz = $('conexion');
    const punto = raiz.querySelector('.punto');
    const textos = {
      conectado: 'Conectado' + (latencia !== null ? ` (${latencia} ms)` : ''),
      conectando: 'Conectando…',
      desconectado: 'Sin conexión',
      detenido: 'Desconectado',
    };
    $('conexion-texto').textContent = textos[conexion.estado];
    punto.className = 'punto ' + { conectado: 'verde', conectando: 'ambar', desconectado: 'rojo', detenido: 'rojo' }[conexion.estado];
  }

  function pintarJugadores() {
    const abajo = yo.color === 'b' ? 'b' : 'w';
    pintarPlaca($('jugador-arriba'), contrario(abajo));
    pintarPlaca($('jugador-abajo'), abajo);
  }

  function pintarPlaca(raiz, color) {
    const esYo = soyJugador() && yo.color === color;
    const info = estado ? estado.jugadores[color] : null;
    raiz.querySelector('.ficha').className = 'ficha ' + (color === 'w' ? 'blanca' : 'negra');
    raiz.querySelector('.nombre').textContent = estado ? nombreDe(color) + (esYo ? ' (tú)' : '') : '';
    raiz.querySelector('.color').textContent = textoColor(color);

    let texto = '';
    let clase = '';
    if (info) {
      if (esYo) {
        texto = conexion.estado === 'conectado' ? 'en línea' : 'sin conexión';
        clase = conexion.estado === 'conectado' ? 'verde' : 'rojo';
      } else if (!info.ocupado) {
        texto = 'esperando jugador';
        clase = 'ambar';
      } else if (info.conectado) {
        texto = 'en línea';
        clase = 'verde';
      } else {
        texto = 'sin conexión hace ' + formatearTiempo(segundosDesde(desconectadoDesde[color]));
        clase = 'rojo';
      }
    }
    raiz.querySelector('.senal').textContent = texto;
    raiz.querySelector('.senal-punto').className = 'senal-punto punto ' + clase;
    raiz.classList.toggle('le-toca', Boolean(estado && !estado.fin && ambosSentados() && estado.turno === color));
  }

  function formatearTiempo(segundos) {
    if (segundos < 60) return segundos + ' s';
    const minutos = Math.floor(segundos / 60);
    return minutos + ' min ' + String(segundos % 60).padStart(2, '0') + ' s';
  }

  function segundosParaReclamar() {
    if (!estado || !soyJugador()) return null;
    const rival = contrario(yo.color);
    const info = estado.jugadores[rival];
    if (estado.fin || !info.ocupado || info.conectado || !desconectadoDesde[rival]) return null;
    return Math.max(0, estado.segundosAbandono - segundosDesde(desconectadoDesde[rival]));
  }

  function textoResultado(fin) {
    const gane = soyJugador() && fin.ganador === yo.color;
    const perdi = soyJugador() && fin.ganador && fin.ganador !== yo.color;
    const ganan = fin.ganador ? 'Ganan las ' + textoColor(fin.ganador) : '';
    switch (fin.tipo) {
      case 'jaquemate':
        return gane ? '¡Ganaste por jaque mate!' : perdi ? 'Perdiste por jaque mate' : ganan + ' por jaque mate';
      case 'rendicion':
        return gane ? '¡Ganaste! Tu rival se rindió' : perdi ? 'Te rendiste' : ganan + ' por rendición';
      case 'abandono':
        return gane ? '¡Ganaste! Tu rival abandonó la partida' : perdi ? 'Perdiste por abandono' : ganan + ' por abandono';
      case 'ahogado':
        return 'Tablas por rey ahogado';
      case 'material':
        return 'Tablas por material insuficiente';
      case 'repeticion':
        return 'Tablas por triple repetición';
      case 'cincuenta':
        return 'Tablas por la regla de los 50 movimientos';
      case 'acuerdo':
        return 'Tablas de común acuerdo';
      default:
        return 'Partida terminada';
    }
  }

  function pintarEstadoPartida() {
    let titulo = '';
    let detalle = '';
    let tono = '';
    if (!estado) {
      titulo = 'Entrando a la partida…';
      detalle = yo.codigo ? 'Código ' + yo.codigo : '';
    } else if (estado.fin) {
      const jugadas = Math.ceil(estado.numJugadas / 2);
      titulo = textoResultado(estado.fin);
      detalle = jugadas === 0 ? 'No se hizo ninguna jugada.' : `La partida duró ${jugadas} ${jugadas === 1 ? 'jugada' : 'jugadas'}.`;
      tono = 'final';
    } else if (soyJugador() && conexion.estado !== 'conectado') {
      titulo = 'Sin conexión';
      detalle = 'Tus jugadas no se pueden enviar hasta que vuelva la conexión.';
      tono = 'problema';
    } else if (!ambosSentados()) {
      titulo = soyJugador() ? 'Esperando a tu rival' : 'Esperando jugadores';
      detalle = soyJugador() ? 'Mándale el enlace o el código de la partida.' : '';
    } else if (!soyJugador()) {
      titulo = 'Estás viendo la partida';
      detalle = `Le toca a ${nombreDe(estado.turno)} (${textoColor(estado.turno)}).`;
    } else if (pendiente) {
      titulo = 'Enviando tu jugada…';
      detalle = `${sanEs(pendiente.san)} espera la confirmación del servidor.`;
    } else if (estado.turno === yo.color) {
      titulo = estado.enJaque ? 'Te toca. Estás en jaque' : 'Te toca';
      detalle = `Juegas con ${textoColor(yo.color)}.`;
      tono = estado.enJaque ? 'problema' : 'turno';
    } else {
      const rival = contrario(yo.color);
      titulo = `Le toca a ${nombreDe(rival)}`;
      const segundos = segundosParaReclamar();
      if (segundos !== null) {
        detalle = segundos > 0
          ? `${nombreDe(rival)} perdió la conexión. Si no vuelve en ${segundos} s, podrás reclamar la victoria.`
          : `${nombreDe(rival)} sigue sin conexión. Puedes esperarlo o reclamar la victoria.`;
        tono = 'problema';
      } else {
        detalle = estado.enJaque ? 'Le diste jaque.' : 'Espera su jugada.';
      }
    }
    $('estado-titulo').textContent = titulo;
    $('estado-detalle').textContent = detalle;
    $('estado-detalle').hidden = !detalle;
    $('estado-partida').dataset.tono = tono;
  }

  // Las acciones se reconstruyen solo cuando cambian, para no perder el foco del teclado.
  let firmaAcciones = '';
  function pintarAcciones() {
    const lista = calcularAcciones();
    const firma = JSON.stringify(lista.map((a) => [a.tipo, a.texto, a.clase, a.deshabilitado]));
    if (firma === firmaAcciones) return;
    firmaAcciones = firma;
    const raiz = $('acciones');
    raiz.textContent = '';
    for (const a of lista) {
      if (a.tipo === 'texto') {
        raiz.append(crear('p', 'accion-texto', a.texto));
      } else {
        const boton = crear('button', 'boton ' + (a.clase || ''), a.texto);
        boton.type = 'button';
        boton.disabled = Boolean(a.deshabilitado);
        boton.addEventListener('click', a.accion);
        raiz.append(boton);
      }
    }
    raiz.hidden = lista.length === 0;
  }

  function calcularAcciones() {
    if (!estado || !soyJugador()) return [];
    const sinConexion = conexion.estado !== 'conectado';
    const rival = contrario(yo.color);
    const acciones = [];
    const boton = (texto, accion, clase) => acciones.push({ tipo: 'boton', texto, accion, clase, deshabilitado: sinConexion });
    const texto = (t) => acciones.push({ tipo: 'texto', texto: t });

    if (estado.fin) {
      if (estado.revancha[yo.color]) texto(`Pediste la revancha. Esperando a ${nombreDe(rival)}.`);
      else if (estado.revancha[rival]) {
        texto(`${nombreDe(rival)} quiere la revancha.`);
        boton('Aceptar la revancha', () => enviar({ tipo: 'revancha' }), 'primario');
      } else {
        boton('Pedir revancha', () => enviar({ tipo: 'revancha' }), 'primario');
      }
      return acciones;
    }
    if (!ambosSentados()) return acciones;

    if (segundosParaReclamar() === 0) boton('Reclamar la victoria', () => enviar({ tipo: 'reclamar_abandono' }), 'primario');

    if (confirmandoRendicion) {
      texto('¿Seguro que quieres rendirte?');
      boton('Sí, me rindo', () => {
        confirmandoRendicion = false;
        enviar({ tipo: 'rendirse' });
      }, 'peligro');
      boton('Cancelar', () => {
        confirmandoRendicion = false;
        pintarAcciones();
      });
      return acciones;
    }

    if (estado.ofertaTablas === rival) {
      texto(`${nombreDe(rival)} te ofrece tablas.`);
      boton('Aceptar tablas', () => enviar({ tipo: 'responder_tablas', acepta: true }), 'primario');
      boton('Rechazar', () => enviar({ tipo: 'responder_tablas', acepta: false }));
    } else if (estado.ofertaTablas === yo.color) {
      texto('Ofreciste tablas. Esperando respuesta.');
    } else {
      boton('Ofrecer tablas', () => enviar({ tipo: 'ofrecer_tablas' }));
    }
    boton('Rendirse', () => {
      confirmandoRendicion = true;
      pintarAcciones();
    });
    return acciones;
  }

  function pintarCompartir() {
    const visible = Boolean(estado && soyJugador() && !ambosSentados());
    $('compartir').hidden = !visible;
    if (!visible) return;
    const enlace = enlaceDeSala(yo.codigo);
    $('enlace-sala').value = enlace || yo.codigo;
    $('compartir-codigo').textContent = yo.codigo;
  }

  let firmaPlanilla = '';
  function pintarPlanilla() {
    const jugadas = estado ? estado.jugadas.slice() : [];
    if (pendiente) jugadas.push(pendiente.san + '…');
    const firma = (estado ? estado.codigo + estado.partida : '') + '|' + jugadas.join(' ');
    if (firma === firmaPlanilla) return;
    firmaPlanilla = firma;
    const cuerpo = $('planilla');
    cuerpo.textContent = '';
    for (let k = 0; k < jugadas.length; k += 2) {
      const fila = crear('tr');
      fila.append(crear('td', 'numero', String(k / 2 + 1)));
      for (const j of [jugadas[k], jugadas[k + 1]]) {
        const celda = crear('td', '', j ? sanEs(j.replace(/…$/, '')) : '');
        if (j && j.endsWith('…')) {
          celda.classList.add('en-espera');
          celda.textContent += ' (enviando)';
        }
        fila.append(celda);
      }
      cuerpo.append(fila);
    }
    $('planilla-vacia').hidden = jugadas.length > 0;
    const caja = $('caja-planilla');
    caja.scrollTop = caja.scrollHeight;
  }

  function pintarSala() {
    $('codigo-sala').textContent = yo.codigo || '';
    $('boton-copiar').hidden = !yo.codigo;
  }

  function pintarInicio() {
    const conectado = conexion.estado === 'conectado';
    $('boton-crear').disabled = !conectado;
    $('boton-unirse').disabled = !conectado;
    const info = mensajeDeConexion();
    const nota = $('nota-conexion');
    nota.hidden = !info;
    if (info) {
      const separador = /[.…!?]$/.test(info.titulo) ? ' ' : '. ';
      nota.textContent = info.titulo + (info.detalle ? separador + info.detalle : '');
    }

    const ultima = guardado.leer('ultimaSala');
    const puedeVolver = ultima && guardado.leer('token.' + ultima);
    $('volver').hidden = !puedeVolver;
    if (puedeVolver) $('volver-codigo').textContent = ultima;
  }

  function actualizarTitulo() {
    const meToca = estado && !estado.fin && soyJugador() && ambosSentados() && estado.turno === yo.color && !pendiente;
    document.title = meToca ? '(Te toca) Ajedrez en línea' : 'Ajedrez en línea';
  }

  function pintarTodo() {
    pintarConexion();
    if (!$('pantalla-inicio').hidden) pintarInicio();
    if (!$('pantalla-sala').hidden) {
      pintarSala();
      pintarJugadores();
      pintarTablero();
      pintarEstadoPartida();
      pintarCompartir();
      pintarAcciones();
      pintarPlanilla();
    }
    actualizarTitulo();
  }

  function mostrarPantalla(cual) {
    $('pantalla-inicio').hidden = cual !== 'inicio';
    $('pantalla-sala').hidden = cual !== 'sala';
  }

  function mostrarErrorInicio(texto) {
    const el = $('error-inicio');
    el.textContent = texto || '';
    el.hidden = !texto;
  }

  // Avisos que aparecen abajo unos segundos
  function avisar(texto, tipo) {
    if (!texto) return;
    const zona = $('avisos');
    const aviso = crear('div', 'aviso ' + (tipo || ''), texto);
    zona.append(aviso);
    while (zona.children.length > 3) zona.firstChild.remove();
    setTimeout(() => aviso.remove(), tipo === 'alerta' || tipo === 'error' ? 9000 : 5000);
  }

  // ---------------------------------------------------------------
  // Arranque
  // ---------------------------------------------------------------
  function iniciar() {
    tableros.juego = construirTablero($('tablero'), true);
    tableros.muestra = construirTablero($('tablero-muestra'), false);
    pintarCasillas(tableros.muestra, { tablero: new Ajedrez(FEN_INICIAL).tablero(), volteado: false });

    $('nombre').value = yo.nombre;
    $('form-crear').addEventListener('submit', crearPartida);
    $('form-unirse').addEventListener('submit', unirseAPartida);
    $('codigo').addEventListener('input', (e) => {
      e.target.value = e.target.value.toUpperCase();
    });
    $('boton-volver').addEventListener('click', () => entrarASala(guardado.leer('ultimaSala')));
    $('boton-salir').addEventListener('click', salir);
    $('boton-copiar').addEventListener('click', copiarEnlace);
    $('boton-copiar-2').addEventListener('click', copiarEnlace);
    $('cancelar-coronacion').addEventListener('click', () => {
      coronando = null;
      pintarTablero();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && (coronando || seleccion)) {
        coronando = null;
        seleccion = null;
        pintarTablero();
      }
    });

    // Si la página se abrió con ?sala=CODIGO:
    //  - si ya eres jugador de esa sala (tienes su token), entras directo;
    //  - si no, te mostramos la invitación para que pongas tu nombre.
    const codigoUrl = limpiarCodigo(new URLSearchParams(location.search).get('sala'));
    if (codigoUrl && guardado.leer('token.' + codigoUrl)) {
      yo.codigo = codigoUrl;
      mostrarPantalla('sala');
    } else {
      mostrarPantalla('inicio');
      if (codigoUrl) {
        $('codigo').value = codigoUrl;
        $('invitacion').hidden = false;
        $('invitacion-codigo').textContent = codigoUrl;
        $('formularios').classList.add('invitado');
        $('boton-unirse').textContent = 'Entrar a la partida';
        document.querySelector('label[for="codigo"]').textContent = 'Código de la partida';
        $('boton-unirse').classList.add('primario');
        $('boton-crear').classList.remove('primario');
        $('nombre').focus();
      }
    }

    // Avisos del navegador sobre la red
    window.addEventListener('offline', () => cortarConexion());
    window.addEventListener('online', () => {
      if (conexion.estado === 'desconectado') {
        conexion.intentos = 0;
        programarReconexion(true);
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if (conexion.estado === 'conectado') enviar({ tipo: 'ping', t: Date.now() });
      else if (conexion.estado === 'desconectado') programarReconexion(true);
    });

    // Vigilante: revisa cada segundo que la conexión siga viva y actualiza los contadores
    setInterval(() => {
      const ahora = Date.now();
      if (conexion.estado === 'conectado' && ahora - conexion.ultimoMensaje > SILENCIO_MAXIMO_MS) {
        cortarConexion();
      } else if (pendiente && ahora - pendiente.enviadoEn > ESPERA_CONFIRMACION_MS) {
        cortarConexion(); // el servidor no confirmó a tiempo: algo pasa con la conexión
      }
      pintarTodo();
    }, 1000);
    setInterval(() => {
      if (conexion.estado === 'conectado') enviar({ tipo: 'ping', t: Date.now() });
    }, INTERVALO_PING_MS);

    conectar();
    pintarTodo();
  }

  // Para las pruebas automáticas: deja ver el estado interno sin modificarlo.
  window.__ajedrez = {
    get conexion() {
      return conexion.estado;
    },
    get pendiente() {
      return pendiente;
    },
    get estado() {
      return estado;
    },
    get yo() {
      return Object.assign({}, yo);
    },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
})();
