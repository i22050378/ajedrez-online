# Ajedrez en línea con WebSocket

Ajedrez para dos jugadores en tiempo real, de una computadora a otra.
Las jugadas viajan por **WebSocket**: una conexión que se abre una vez y se queda
abierta, así el servidor le avisa al rival en el instante en que mueves.

---

## Cómo funciona

```
  Laptop A (navegador)                                Laptop B (navegador)
  página de tu dominio en Hostinger                   página de tu dominio en Hostinger
          │                                                   │
          │  wss://  conexión WebSocket siempre abierta       │
          └──────────────►  Servidor en Render  ◄─────────────┘
                            (el árbitro: Node.js + ws)
```

1. Cada navegador descarga la página (HTML, CSS y JavaScript) desde Hostinger.
2. La página abre una conexión WebSocket con el servidor que está en Render.
3. Cuando mueves, el navegador manda un mensaje como
   `{"tipo":"mover","desde":"e2","hasta":"e4","numJugadas":0}`.
4. El servidor revisa con las reglas (`reglas.js`) que sea tu turno y que la
   jugada sea legal. Si todo está bien, les manda el tablero nuevo **a los dos**.

**Regla de oro:** una jugada solo existe si el servidor la aceptó. Por eso, si a
un jugador se le va el internet y mueve, su rival nunca ve esa jugada.

**¿Por qué el servidor no va en Hostinger?** Los planes de hosting web de Hostinger
(incluido el Unlimited) solo permiten conexiones WebSocket *de salida*: no aceptan
conexiones que llegan. Por eso la página vive en Hostinger (con tu dominio) y el
servidor WebSocket vive en Render, que tiene un plan gratis.

---

## Archivos

```
ajedrez-online/
├── package.json          ← dependencia (ws) y comandos: npm start, npm test
├── servidor/
│   └── server.js         ← el árbitro: WebSocket, salas, validación, latidos, respaldos
├── public/               ← ESTO es lo que se sube a Hostinger
│   ├── index.html        ← la página
│   ├── estilos.css       ← el diseño (tablero estilo talavera)
│   ├── config.js         ← aquí va la dirección de tu servidor en Render
│   ├── reglas.js         ← reglas del ajedrez (las usan el navegador Y el servidor)
│   └── cliente.js        ← tablero, conexión, reconexión y avisos
└── pruebas/
    ├── reglas.test.js    ← pruebas de las reglas
    └── servidor.test.js  ← pruebas del servidor (incluye cortes de internet)
```

---

## 1. Probar en tu laptop

1. Instala **Node.js** (la versión LTS) desde <https://nodejs.org>.
2. Abre una terminal en la carpeta `ajedrez-online` y escribe:
   ```
   npm install
   npm start
   ```
3. Abre <http://localhost:3000>, pon tu nombre y presiona **Crear partida**.
4. Presiona **Copiar enlace** y abre ese enlace en una **ventana de incógnito**.
   Cada ventana normal recuerda quién eres; la de incógnito cuenta como otra persona.
5. Juega contra ti mismo en las dos ventanas.

### Jugar en la misma red WiFi (sin Render)

La laptop que corre `npm start` sirve el juego para las dos:

1. En esa laptop busca su IP: en Windows escribe `ipconfig` en la terminal y busca
   "Dirección IPv4" (algo como `192.168.1.50`). En Mac: `ipconfig getifaddr en0`.
2. Tu compañero abre en su navegador `http://192.168.1.50:3000` (con tu IP).
3. Si Windows pregunta si permites que Node.js use la red, elige **Permitir**.

Algunas redes de escuela no dejan que las computadoras se vean entre sí. Si no
funciona, usen el hotspot de un celular o la versión publicada en internet.

---

## 2. Publicarlo en internet

### Paso A. Sube el código a GitHub

1. Crea una cuenta en <https://github.com> (si no tienes).
2. Crea un repositorio nuevo, por ejemplo `ajedrez-online`. Puede ser privado.
3. En el repositorio, elige **Add file → Upload files** y arrastra todo el
   contenido de la carpeta `ajedrez-online` (sin `node_modules` si existe).
4. Presiona **Commit changes**.

### Paso B. Crea el servidor en Render

1. Entra a <https://render.com> y regístrate con tu cuenta de GitHub.
2. Presiona **New → Web Service** y elige tu repositorio `ajedrez-online`.
3. Llena el formulario así:

   | Campo | Valor |
   |---|---|
   | Name | `ajedrez-tunombre` (será tu dirección: `ajedrez-tunombre.onrender.com`) |
   | Language | Node |
   | Build Command | `npm install` |
   | Start Command | `npm start` |
   | Instance Type | **Free** |

4. En **Environment Variables** agrega:

   | Nombre | Valor |
   |---|---|
   | `SECRETO` | Un texto largo inventado, por ejemplo 40 letras y números al azar. Sirve para recuperar las partidas si el servidor se reinicia. No lo compartas. |
   | `ORIGENES_PERMITIDOS` | Tu dominio con `https://` y sin `/` al final. Si usas con y sin `www`, pon los dos separados por coma: `https://tudominio.com,https://www.tudominio.com` |

5. (Opcional) En **Advanced → Health Check Path** escribe `/salud`.
6. Presiona **Deploy Web Service** y espera a que diga **Live**.
7. Comprueba que funciona: abre `https://ajedrez-tunombre.onrender.com/salud`.
   Debe mostrar algo como `{"ok":true,"salas":0,...}`.

> Dato útil: `https://ajedrez-tunombre.onrender.com` también sirve la página del
> juego. Si algo falla con Hostinger el día de la presentación, pueden jugar ahí.

### Paso C. Pon la dirección del servidor en `config.js`

Abre `public/config.js` y cambia la dirección por la tuya. Ojo: empieza con
**wss://** (no con https://):

```js
window.CONFIG_AJEDREZ = {
  servidor: 'wss://ajedrez-tunombre.onrender.com',
};
```

### Paso D. Sube la página a Hostinger

1. Entra a hPanel → **Sitios web** → **Panel** (Dashboard) junto a tu dominio →
   **Administrador de archivos** (File Manager).
2. Abre la carpeta `public_html`.
   Si ya tienes otra página ahí, crea una carpeta `ajedrez` y entra en ella;
   el juego quedará en `https://tudominio.com/ajedrez/`.
3. Sube los 5 archivos de la carpeta `public/`: `index.html`, `estilos.css`,
   `config.js`, `reglas.js` y `cliente.js`.
4. Revisa que tu dominio tenga el candado de **SSL** activo (hPanel → Seguridad → SSL).
5. Abre `https://tudominio.com`, crea una partida y mándale el enlace a tu compañero.

> **Antes de presentar:** el plan gratis de Render "se duerme" si pasan 15 minutos
> sin uso y tarda como un minuto en despertar. Abre la página un minuto antes
> (o abre `/salud`) para que ya esté despierto.

---

## 3. Qué pasa cuando algo falla

| Situación | Qué ven los jugadores | Cómo lo resuelve el código |
|---|---|---|
| A un jugador se le va el internet y mueve | Su jugada aparece como "Enviando…"; a los 6 segundos se deshace y sale "Sin conexión". El rival **nunca** ve esa jugada y le aparece "X perdió la conexión". | Una jugada solo cuenta si el servidor la confirma. El navegador espera la confirmación 6 s. El servidor detecta conexiones muertas con un latido cada 5 s. |
| Vuelve el internet | Se reconecta solo y le avisa si su jugada llegó o no. Si no llegó, le sigue tocando. | Reconexión automática con esperas de 1, 2, 4, 8 y 15 s. Al volver, el servidor manda el tablero real. |
| La conexión se corta justo después de que el servidor aceptó la jugada | La jugada sí cuenta para los dos y se avisa "sí llegó". | Se compara la jugada pendiente con el historial del servidor. |
| El navegador sabe que no hay red | Aparece "Sin internet" al instante. | Eventos `online` / `offline` del navegador. |
| Recargar la página o cerrarla y volver con el enlace | Recupera su lugar y la partida. | Cada jugador guarda un *token* (su "llave" del asiento) en el navegador. |
| Abrir la partida en otra pestaña | La pestaña vieja dice "Abriste esta partida en otra pestaña" y se detiene. | El servidor cierra la conexión vieja con el código 4001; esa pestaña no se reconecta sola. |
| Mensaje que llega tarde, o jugada sobre un tablero viejo | Se rechaza y se manda el tablero correcto. | Cada jugada lleva `numJugadas` (cuántas jugadas había cuando moviste). |
| Jugada ilegal, fuera de turno o de alguien que no es jugador | Se rechaza con una explicación. | El servidor valida todo con `reglas.js`. |
| El rival no vuelve | Después de 60 s aparece el botón **Reclamar la victoria**. | Variable `SEGUNDOS_ABANDONO`. |
| El servidor se reinicia o se cae | Los dos ven "Reconectando…" y la partida se recupera sola. | Cada estado trae un *respaldo* firmado (HMAC con `SECRETO`). Al volver, un jugador lo manda y el servidor reconstruye la partida. Nadie puede alterarlo porque no conoce el secreto. |
| El servidor de Render está dormido | "Conectando… puede tardar hasta un minuto". | Reintentos automáticos. |
| Un tercero abre el enlace | Entra como espectador: ve la partida pero no puede mover. | Los dos asientos ya tienen dueño. |
| Alguien manda mensajes raros o demasiados | Se ignoran o se corta esa conexión. | Validación de cada mensaje y límite de 60 mensajes cada 10 s. |
| Otro sitio web intenta usar tu servidor | Se rechaza la conexión. | Variable `ORIGENES_PERMITIDOS`. |

---

## 4. Los mensajes WebSocket

Todos los mensajes son texto en formato JSON con un campo `tipo`.

**Del navegador al servidor**

| Mensaje | Ejemplo | Para qué |
|---|---|---|
| `crear` | `{"tipo":"crear","color":"w","nombre":"Ana"}` | Crear una partida |
| `unirse` | `{"tipo":"unirse","codigo":"K7Q2XH","token":"..."}` | Entrar o volver a una partida |
| `mover` | `{"tipo":"mover","desde":"e2","hasta":"e4","numJugadas":0}` | Hacer una jugada |
| `rendirse`, `ofrecer_tablas`, `responder_tablas`, `reclamar_abandono`, `revancha` | `{"tipo":"rendirse"}` | Los botones del juego |
| `restaurar` | `{"tipo":"restaurar","respaldo":{...},"token":"..."}` | Recuperar la partida si el servidor se reinició |
| `ping` | `{"tipo":"ping","t":1733000000000}` | Medir la velocidad de la conexión |

**Del servidor al navegador**

| Mensaje | Para qué |
|---|---|
| `hola` | Versión del protocolo, en cuanto te conectas |
| `bienvenida` | Código de la partida, tu color y tu token |
| `estado` | El tablero (en formato FEN), las jugadas, a quién le toca, quién está conectado y el respaldo |
| `rechazada` | Tu jugada no se aceptó y por qué |
| `error`, `aviso` | Problemas o explicaciones |
| `latido` | Cada 5 segundos, para saber que la conexión sigue viva |
| `reemplazado` | Abriste la partida en otra pestaña |

El "saludo" (handshake) está en `servidor/server.js`: el navegador manda una
petición HTTP con el encabezado `Upgrade: websocket`, el servidor responde
`101 Switching Protocols` y desde ahí la conexión queda abierta en los dos sentidos.

---

## 5. Pruebas automáticas

```
npm test
```

Corre 39 pruebas:

- **Reglas:** cuentan todas las partidas posibles desde 7 posiciones famosas
  (técnica "perft") y las comparan con los números conocidos. Así se comprueban
  enroques, capturas al paso, coronaciones y piezas clavadas. También prueban
  jaque mate, rey ahogado, tablas y la notación.
- **Servidor:** crear y unirse, turnos, jugadas ilegales, el caso "se va el
  internet y el jugador mueve", reconexión, pestañas duplicadas, espectadores,
  tablas, rendición, revancha, abandono, reinicio del servidor con respaldo,
  mensajes maliciosos y orígenes no permitidos.

---

## 6. Problemas comunes

| Mensaje o síntoma | Solución |
|---|---|
| "Falta configurar el servidor" | En `config.js` sigue diciendo `TU-SERVICIO`. Pon tu dirección de Render (Paso C). |
| "La dirección del servidor debe empezar con wss://" | En `config.js` usa `wss://`, no `ws://` ni `https://`. |
| "El servidor no acepta este sitio" | En Render, `ORIGENES_PERMITIDOS` debe tener tu dominio exacto, con `https://`, con o sin `www` según como lo abras. |
| Se queda en "Conectando…" mucho tiempo | El servidor de Render estaba dormido (tarda como un minuto) o falló. Revisa la pestaña **Logs** de tu servicio en Render. |
| Subiste cambios a Hostinger y no se ven | Recarga sin caché con **Ctrl + F5**. |
| "Abriste esta partida en otra pestaña" al probar solo | Para el segundo jugador usa una ventana de incógnito. |

### Variables de entorno del servidor

| Variable | Para qué | Valor por defecto |
|---|---|---|
| `PORT` | Puerto (Render lo pone solo) | 3000 |
| `SECRETO` | Firmar los respaldos de las partidas | uno al azar (las partidas no se recuperan si el servidor se reinicia) |
| `ORIGENES_PERMITIDOS` | Sitios que pueden conectarse | vacío = cualquiera (solo para pruebas) |
| `SEGUNDOS_ABANDONO` | Tiempo antes de poder reclamar la victoria | 60 |
