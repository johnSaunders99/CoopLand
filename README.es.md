# <img src="build/icon.png" width="36" align="top" alt=""> CoopLand

[English](README.md) · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · **Español** · [日本語](README.ja.md) · [한국어](README.ko.md)

CoopLand reúne a tus asistentes de programación con IA en una sola ventana. Pide a Claude Code que cree una página y a Codex que la revise, sin copiar respuestas de un chat a otro.

**Descargar 1.5.0** · [Windows x64](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-win-x64.zip) · macOS en versión preliminar: [chip de Apple](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-arm64.zip) / [Intel](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-x64.zip)

![Junto a la habitación de Claude Code, un chat sobre un paseo por la costa](docs/images/island-chat.es.png)

## Del chat al archivo final

**Compara ideas.** ¿Qué pondrías primero en una guía para pasear por la costa, el mapa o las indicaciones? En la **Mesa redonda**, dos o tres modelos proponen sus diseños por separado y luego los evalúan de forma anónima. Tú eliges.

**Reparte el trabajo.** En el chat, elige **Convertir en tarea**. Un asistente prepara la página con la ruta de la cafetería al faro. Otro comprueba si la rampa se ve bien en el móvil.

**Encuentra el archivo.** Marca `seaside-walk.html` como entrega final. Cuando esté listo, haz clic en **Resultados** para verlo en su carpeta.

## De vuelta en las islas

Cada asistente tiene su propia isla. Cuando alguno espera tu respuesta o tu aprobación, se ilumina el buzón del muelle.

En la **Plaza del pueblo**, pon un banco en el parque. Quizá encuentres a dos vecinos leyendo juntos al salir del trabajo. Hay 58 estilos para los 20 habitantes.

<p align="center"><img src="docs/images/pixel-islands.es.png" width="680" alt="Las islas de Codex, Claude Code, DeepSeek y Gemini alrededor del muelle, en pixel art"></p>

## Primeros pasos

1. Basta con **una** herramienta de línea de comandos (CLI). Instala Claude Code, Codex, Antigravity o DeepSeek Harness e inicia sesión. Se aplican los precios y límites de tu proveedor.
2. Descomprime el ZIP completo. Abre `CoopLand.exe` en Windows 10/11 x64 o `CoopLand.app` en macOS 12 o posterior.
3. Elige un asistente en la pantalla de bienvenida. Entra en su isla y selecciona la carpeta de un proyecto para empezar a conversar.

**¿Vas a actualizar?** Cierra CoopLand por completo y haz una copia de seguridad de toda la carpeta de datos antes de abrir la nueva versión.

<details>
<summary>Verificar la descarga, elegir versión para Mac y añadir más asistentes</summary>

Antes de descomprimir el ZIP, compara su suma SHA-256 con la de las [notas de la versión](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0). Si no coincide, no ejecutes la aplicación. En «Acerca de este Mac» puedes ver si tienes un chip de Apple de la serie M o un procesador Intel.

La versión de Windows no está firmada. SmartScreen puede mostrar un aviso la primera vez. La versión preliminar para Mac tiene una firma ad hoc, sin Apple Developer ID ni certificación notarial de Apple. macOS puede bloquear el primer inicio. Hasta ahora solo se ha probado en las máquinas Mac de compilación de GitHub.

Al iniciar, CoopLand detecta las versiones de las CLI instaladas. No instala herramientas ni comprueba tu inicio de sesión. Si no detecta una CLI, indica la ruta completa en **Ajustes de la isla**. En Mac también consulta el `PATH` del shell de inicio de sesión.

En **Añadir isla** también encontrarás Gemini CLI, Qwen Code, Qoder CLI, OpenCode, Kiro CLI, Kimi Code y Grok Build. Puedes elegir entre ocho idiomas en los ajustes.

Las [actualizaciones](https://github.com/johnSaunders99/CoopLand/releases/latest) son manuales. Consulta la carpeta de datos en **Ajustes de la isla → Datos y almacenamiento**. Las rutas predeterminadas son `%APPDATA%\CoopLand` en Windows y `~/Library/Application Support/CoopLand` en macOS. Conserva la aplicación anterior y descomprime la nueva en otra carpeta.

</details>

<details>
<summary>Privacidad, costes y acceso a los archivos</summary>

CoopLand guarda las conversaciones y los ajustes en tu equipo, no envía telemetría ni lee o guarda tus credenciales de las CLI. Para usar DeepSeek, GLM o Kimi a través de Claude Code, escribe tu clave de API en el archivo de configuración de esa isla. CoopLand no lo lee.

El servicio de colaboración entre islas solo escucha en `127.0.0.1` y solo acepta solicitudes de conversaciones de CoopLand. Las CLI pueden enviar tus mensajes y el contexto del proyecto a sus proveedores.

En la mesa redonda, cada participante recibe la pregunta y el contexto, comparte su propuesta para que los demás la revisen y consume su propia cuota. Los chats de grupo también consumen tokens. El diario de los habitantes se queda en tu equipo y no se envía a los modelos.

El registro de uso solo suma los costes que comunica la CLI. Que no se muestre la cuota no significa que se haya agotado.

Revisa los permisos antes de asignar tareas. Los asistentes pueden modificar archivos y ejecutar comandos. **Turbo** aprueba automáticamente las solicitudes de permiso en esa conversación. Si usas Antigravity con AI Pro, consulta las condiciones de tu plan.

**Resultados** muestra el archivo en su carpeta sin ejecutarlo. Si tienes Git, los puntos de control te permiten comparar cambios y ver qué se restauraría sin añadir commits al historial del proyecto.

</details>

<details>
<summary>Compilar desde el código fuente y ejecutar pruebas</summary>

Con Node.js 24 o posterior, ejecuta `npm ci`, `npm run build` y `npm start` en la carpeta del proyecto. En Windows también puedes usar el [script de inicio](啟動碼嶼.cmd) después de `npm ci`.

`npm test` ejecuta las pruebas unitarias, `npm run e2e` prueba los flujos de escritorio y `npm run l10n` comprueba las traducciones. Las pruebas usan proveedores simulados. Para crear el ZIP, ejecuta `npm run pack:win` en Windows o `npm run pack:mac` en un Mac.

</details>

## Arte y licencia

El código fuente de CoopLand se distribuye con [licencia MIT](LICENSE). Algunas ilustraciones de personajes solo se pueden usar con fines no comerciales y ciertas adaptaciones deben compartirse bajo las mismas condiciones. Consulta los [créditos y las condiciones de uso de las ilustraciones](src/renderer/assets/island/CREDITS.md), que incluyen la atribución a [meow-ai-arena](https://github.com/chen-006/meow-ai-arena).

> Referencia para el diseño de los personajes: 小叶子XIYZ (Bilibili); arte y producción: 喵了个猫了个咪了个猫.
