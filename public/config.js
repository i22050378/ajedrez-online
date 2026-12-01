// config.js — Dirección del servidor WebSocket (el árbitro).
//
// Cambia la dirección de abajo por la de TU servicio en Render.
// Debe empezar con wss:// (la "s" es de "seguro", igual que en https).
//
// Ejemplo: si tu servicio en Render se llama "ajedrez-ana", la dirección es
//          wss://ajedrez-ana.onrender.com
//
// Nota: cuando pruebas con "npm start" en tu laptop, este archivo NO se usa;
// el servidor manda su propia configuración para conectarse a sí mismo.
window.CONFIG_AJEDREZ = {
  servidor: 'wss://TU-SERVICIO.onrender.com',
};
