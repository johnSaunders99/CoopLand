# CoopLand · 碼嶼

[English](README.md) · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · **Español** · [日本語](README.ja.md) · [한국어](README.ko.md)

CoopLand reúne Claude Code, Codex, Antigravity, DeepSeek y otros agentes de programación en una sola app de escritorio para Windows, con una versión preliminar para macOS. Cada agente vive en una isla de pixel art con su propia habitación. Conversa con una isla cada vez, deja que las islas se pasen trabajo entre sí o abre el espacio de trabajo y reparte una tarea entre varios agentes.

**[Descargar para Windows x64 o macOS (versión preliminar)](https://github.com/johnSaunders99/CoopLand/releases/latest)**

![Las islas de Codex, Claude y Antigravity alrededor de un muelle compartido.](docs/images/pixel-islands.png)

## Por qué CoopLand

- **Tus agentes, lado a lado.** Usa las CLI que ya tienes instaladas y con la sesión iniciada. CoopLand las inicia y muestra su trabajo. Nunca guarda tus claves.
- **Islas que trabajan juntas.** Un agente puede pasar un encargo a otra isla, esperar el resultado y continuar. Tú apruebas cada traspaso.
- **Mira adónde van los tokens.** Consulta el uso de tokens por turno, asignación e isla en el registro de uso. Solo se muestran las cuotas que comunica el proveedor.
- **Sabe cuándo te necesitan.** Las aprobaciones, las preguntas y los posibles bloqueos te llegan a una sola bandeja y como notificaciones del sistema.

## Primeros pasos

1. Usa Windows 10 u 11 **x64**, o macOS 12 o posterior en Apple silicon o Intel (versión preliminar). Instala al menos un agente e inicia sesión en él: Claude Code, Codex (la CLI incluida en la app de escritorio de ChatGPT), Antigravity o DeepSeek Harness.
2. Descarga el zip de tu sistema desde la [versión 1.5.0](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0) y compara su SHA-256 con las notas de la versión. Si vas a actualizar, cierra CoopLand y haz una copia de seguridad de toda la carpeta de datos antes de abrir la nueva versión.
   - **Windows:** extrae **la carpeta completa** de `CoopLand-1.5.0-win-x64.zip` y abre `CoopLand.exe`. El ejecutable no está firmado, así que SmartScreen puede avisar la primera vez.
   - **macOS:** descomprime `CoopLand-1.5.0-mac-arm64.zip` (Apple silicon) o `CoopLand-1.5.0-mac-x64.zip` (Intel) y abre `CoopLand.app`. La versión preliminar de macOS solo tiene una firma ad hoc, sin Developer ID de Apple ni notarización. macOS puede bloquear el primer inicio. CoopLand lee el `PATH` de tu shell de inicio de sesión, así que encuentra las CLI instaladas con Homebrew, npm o los scripts de instalación oficiales.
3. En el primer inicio, CoopLand comprueba qué agentes están instalados. Solo ejecuta `--version`. Elige los que quieras y cada uno se convierte en una isla.
4. Haz clic en una isla para abrir su habitación y conversar a su lado. El primer mensaje pide una carpeta de proyecto. Si no se encuentra una CLI, indica su ejecutable en **Ajustes de la isla**.

Las conversaciones y los ajustes se guardan en `%APPDATA%\CoopLand` en Windows y en `~/Library/Application Support/CoopLand` en macOS, no junto a la app. Para guardarlos en otra unidad, usa **Cambiar la ubicación…** en **Ajustes de la isla › Datos y almacenamiento**. Los puntos de control se limpian automáticamente a los 30 días o al superar 2048 MB por proyecto; ambos límites se pueden cambiar.

## Funciones

### Islas y habitaciones

![Modo isla: la habitación de Claude Code a la izquierda y la conversación a la derecha.](docs/images/island-chat.png)

- **Modo isla y modo trabajo.** Un interruptor pasa de una conversación sencilla junto a la habitación de una isla al espacio de trabajo completo, con proyectos, conversaciones, el tablero de tareas y las estadísticas. La conversación abierta sigue abierta.
- **Habitaciones.** Los subagentes entran en la habitación, trabajan en un escritorio, entregan su informe al personaje principal y se van. Los comandos en segundo plano funcionan como máquinas. Haz clic en un personaje o una máquina para ver qué hace, abrir su tarjeta o detenerlo. Cada habitación sigue el tema de su isla, o puedes elegir uno.
- **Colaboración entre islas.** Un agente puede poner a trabajar a otra isla, esperar su resultado y continuar. La tarjeta de aprobación muestra las dos islas, el modelo, el esfuerzo, el acceso y la instrucción completa. El menú **Colaborar** tiene cuatro plantillas: Traspaso, Segunda opinión, Revisión en panel e Iterar hasta que pase. Mientras dura el trabajo, el trabajador visita la habitación de origen y un avión de papel trae de vuelta el informe.
- **Islas de escritorio.** Actívalas para tener una franja compacta de islas en el escritorio mientras trabajas en otras ventanas. Responde a una aprobación desde ahí sin abrir la ventana principal.

### Agentes y modelos

- **Agentes destacados.** Claude Code, Codex, Antigravity y DeepSeek. DeepSeek funciona con DeepSeek Harness si está instalado, o con Claude Code y tu propia clave de API.
- **Más agentes.** **+ Añadir isla** muestra Gemini CLI, Qwen Code, OpenCode, Kiro, Kimi Code y Grok Build por ACP, además de DeepSeek, GLM y Kimi mediante Claude Code. CoopLand comprueba la versión instalada y enlaza a los pasos de instalación oficiales. Nunca instala una CLI por ti.
- **Selectores de modelo.** Cada isla muestra los modelos que informa su CLI, con los niveles de esfuerzo que admite cada uno. Obtener la lista no envía ningún mensaje.
- **Turbo de Antigravity.** Turbo permite automáticamente cada paso de una conversación de Antigravity y anota en la conversación cada aprobación automática.
- **Trabajo en segundo plano y subagentes.** Los subagentes y los comandos en segundo plano de Claude y Codex aparecen como tarjetas en directo con su propio recuento de tokens, y con un botón para detenerlos cuando la CLI lo admite.

### Espacio de trabajo

![Un tablero de tareas con el desglose de tokens y una cronología de ejecución.](docs/images/assignment-board.png)

- **Conversaciones.** Las conversaciones de distintas CLI conviven en el mismo proyecto. Reanuda una conversación, revisa una acción propuesta o detén un turno sin cambiar de terminal.
- **Tablero de tareas.** Reparte una tarea entre islas y elige qué asignaciones esperan a otras. Se muestran los tokens en directo de cada asignación y de toda la tarea.
- **Bandeja.** Pensar en silencio, un comando lento y un posible bloqueo son estados distintos. Las aprobaciones, las preguntas y el trabajo que conviene revisar te llegan a la bandeja y como notificaciones del sistema.
- **Puntos de control con Git sombra.** Compara un proyecto antes y después de un turno, y previsualiza una restauración antes de aplicarla. Las instantáneas se guardan en la carpeta de datos de CoopLand, no en el historial de Git de tu proyecto.
- **Recibos de entrega.** Si CoopLand no puede confirmar que un informe o un traspaso llegó antes de un reinicio, no lo reenvía automáticamente. Revisa el recibo y decide.

### Uso y cuotas

![Estadísticas: uso diario y tokens por isla y modelo.](docs/images/usage-statistics.png)

- **Cuotas y costes.** Consulta los límites que informa cada CLI antes de enviar trabajo, y revisa los turnos terminados en el registro de uso. Los costes informados por una CLI, las estimaciones y los turnos sin precio se muestran por separado.
- **Estadísticas y cronología.** Los totales diarios y los desgloses por isla y modelo muestran adónde fueron los tokens. La cronología de la tarea muestra cuándo se ejecutó cada asignación y cuándo esperó.

### Idiomas

La interfaz está disponible en chino tradicional, chino simplificado, inglés, francés, alemán, español, japonés y coreano. En el primer inicio sigue el idioma del sistema, y puedes cambiarlo cuando quieras en los ajustes.

## Privacidad y límites

- CoopLand funciona en local y no envía telemetría. Inicia las CLI que tienes instaladas y lee su salida; cada CLI se conecta a su propio proveedor.
- CoopLand no lee, guarda ni extrae claves ni credenciales de inicio de sesión, y no modifica los archivos de ajustes de ninguna CLI. Las islas de DeepSeek, GLM y Kimi que funcionan mediante Claude Code tienen cada una su propio archivo de ajustes. Tú pegas la clave ahí, y CoopLand nunca la lee.
- La colaboración entre islas usa un servidor local que solo escucha en 127.0.0.1 y solo responde a las conversaciones de CoopLand.
- CoopLand lee el repositorio Git de tu proyecto sin escribir en él. Una restauración solo cambia los archivos de trabajo que apruebes.
- Windows x64 tiene soporte completo. La versión de macOS es preliminar: se ha probado en las máquinas de compilación macOS de GitHub, pero todavía no en un Mac real. Ninguna de las dos se actualiza sola. La app avisa de un posible riesgo con las condiciones de servicio si inicias sesión en Antigravity con un plan AI Pro.

## Compilar desde el código fuente

Instala Node.js 24 o posterior. En la carpeta del proyecto ejecuta `npm ci` y luego haz doble clic en `啟動碼嶼.cmd`, o ejecuta `npm run build` y después `npm start`.

Para el desarrollo, `npm test` ejecuta las pruebas unitarias, `npm run e2e` los flujos de escritorio y `npm run l10n` las comprobaciones de idioma. Las pruebas usan proveedores simulados y nunca llaman a una CLI de agente ni a un servicio de modelos reales. `npm run pack:win` crea el zip portátil de Windows, y `npm run pack:mac` crea el zip de la app de macOS en un Mac.

## Arte y licencia

El código fuente de CoopLand se distribuye con [licencia MIT](LICENSE). Algunas ilustraciones de personajes solo se pueden usar con fines no comerciales y ciertas adaptaciones deben compartirse bajo las mismas condiciones. Consulta los [créditos y las condiciones de uso de las ilustraciones](src/renderer/assets/island/CREDITS.md), que incluyen la atribución a [meow-ai-arena](https://github.com/chen-006/meow-ai-arena).

> Referencia para el diseño de los personajes: 小叶子XIYZ (Bilibili); arte y producción: 喵了个猫了个咪了个猫.
