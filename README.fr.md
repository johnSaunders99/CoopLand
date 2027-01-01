# CoopLand · 碼嶼

[English](README.md) · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md) · **Français** · [Deutsch](README.de.md) · [Español](README.es.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

CoopLand réunit Claude Code, Codex, Antigravity, DeepSeek et d’autres agents de programmation dans une seule application de bureau pour Windows, avec une préversion pour macOS. Chaque agent vit sur une île en pixel art, avec sa propre pièce. Discutez avec une île à la fois, laissez les îles se confier du travail, ou ouvrez l’espace de travail pour répartir une tâche entre plusieurs agents.

**[Télécharger pour Windows x64 ou macOS (préversion)](https://github.com/johnSaunders99/CoopLand/releases/latest)**

![Les îles Codex, Claude et Antigravity autour d’un quai commun.](docs/images/pixel-islands.png)

## Pourquoi CoopLand

- **Tous vos agents au même endroit.** Utilisez les CLI déjà installées et connectées. CoopLand les lance et affiche leur travail, sans jamais conserver vos clés.
- **Des îles qui travaillent ensemble.** Un agent peut confier une tâche à une autre île, attendre le résultat et poursuivre. Vous approuvez chaque délégation.
- **Voyez où partent les tokens.** Le registre indique la consommation de tokens par tour, par affectation et par île. Les quotas ne s’affichent que si le fournisseur les communique.
- **Sachez quand on a besoin de vous.** Approbations, questions et blocages probables arrivent dans une seule boîte de réception et en notifications système.

## Premiers pas

1. Utilisez Windows 10 ou 11 **x64**, ou macOS 12 ou ultérieur sur puce Apple ou Intel (préversion). Installez au moins un agent et connectez-vous : Claude Code, Codex (la CLI fournie avec l’application de bureau ChatGPT), Antigravity ou DeepSeek Harness.
2. Téléchargez le zip de votre système depuis la [version 1.5.0](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0) et comparez son SHA-256 avec les notes de version. Vous effectuez une mise à jour ? Quittez CoopLand et sauvegardez tout le dossier de données avant d’ouvrir la nouvelle version.
   - **Windows :** extrayez **tout le dossier** de `CoopLand-1.5.0-win-x64.zip`, puis ouvrez `CoopLand.exe`. L’exécutable n’est pas signé : SmartScreen peut afficher un avertissement au premier lancement.
   - **macOS :** décompressez `CoopLand-1.5.0-mac-arm64.zip` (puce Apple) ou `CoopLand-1.5.0-mac-x64.zip` (Intel), puis ouvrez `CoopLand.app`. La préversion macOS porte uniquement une signature ad hoc, sans Developer ID Apple ni notarisation. macOS peut bloquer le premier lancement. CoopLand lit le `PATH` de votre shell de connexion et trouve donc les CLI installées avec Homebrew, npm ou les scripts d’installation officiels.
3. Au premier lancement, CoopLand vérifie quels agents sont installés en exécutant seulement `--version`. Cochez ceux que vous voulez : chacun devient une île.
4. Cliquez sur une île pour ouvrir sa pièce et discuter à côté. Le premier message vous demande un dossier de projet. Si une CLI est introuvable, indiquez son exécutable dans **Réglages des îles**.

Les conversations et les réglages sont enregistrés dans `%APPDATA%\CoopLand` sous Windows et dans `~/Library/Application Support/CoopLand` sous macOS, pas à côté de l’application. Pour les placer sur un autre disque, utilisez **Changer d’emplacement…** dans **Réglages des îles › Données et stockage**. Les points de contrôle sont nettoyés automatiquement après 30 jours ou au-delà de 2048 Mo par projet ; les deux limites sont modifiables.

## Fonctionnalités

### Îles et pièces

![Mode Îles : la pièce de Claude Code à gauche, la conversation à droite.](docs/images/island-chat.png)

- **Mode Îles et mode Travail.** Un seul bouton bascule entre une conversation simple à côté de la pièce d’une île et l’espace de travail complet, avec les projets, les discussions, le tableau des tâches et les statistiques. La conversation ouverte reste ouverte.
- **Pièces.** Les sous-agents entrent dans la pièce, travaillent à un bureau, remettent leur rapport au personnage principal et repartent. Les commandes en arrière-plan deviennent des machines. Cliquez sur un personnage ou une machine pour voir ce qu’il fait, ouvrir sa fiche ou l’arrêter. Chaque pièce suit le thème de son île, ou vous en choisissez une.
- **Coopération entre îles.** Un agent peut lancer un agent d’exécution sur une autre île, attendre son résultat et continuer. La carte d’approbation indique les deux îles, le modèle, l’effort, l’accès et le prompt complet. Le menu **Collaborer** propose quatre modèles : Passation, Second avis, Avis croisés et Itérer jusqu’à validation. Pendant le travail, l’agent d’exécution rend visite à la pièce de l’île d’origine, et un avion en papier rapporte le résultat.
- **Îles du bureau.** Activez-les pour garder une rangée compacte d’îles sur le bureau pendant que vous travaillez dans d’autres fenêtres. Répondez à une approbation sans ouvrir la fenêtre principale.

### Agents et modèles

- **Agents à la une.** Claude Code, Codex, Antigravity et DeepSeek. DeepSeek passe par DeepSeek Harness s’il est installé, sinon par Claude Code avec votre propre clé API.
- **Autres agents.** **+ Ajouter une île** propose Gemini CLI, Qwen Code, OpenCode, Kiro, Kimi Code et Grok Build via ACP, ainsi que DeepSeek, GLM et Kimi via Claude Code. CoopLand vérifie la version installée et renvoie vers les instructions d’installation officielles. Il n’installe jamais de CLI à votre place.
- **Choix du modèle.** Chaque île affiche les modèles fournis par sa CLI, avec les niveaux d’effort pris en charge par chacun. Récupérer la liste n’envoie aucun message.
- **Turbo pour Antigravity.** Turbo autorise automatiquement chaque étape d’une conversation Antigravity et consigne chaque autorisation automatique dans la conversation.
- **Tâches en arrière-plan et sous-agents.** Les sous-agents et les commandes en arrière-plan de Claude et de Codex apparaissent en direct sous forme de cartes, avec leurs propres tokens et un bouton d’arrêt lorsque la CLI le permet.

### Espace de travail

![Un tableau des tâches avec la répartition des tokens et une chronologie d’exécution.](docs/images/assignment-board.png)

- **Discussions.** Les discussions de différentes CLI sont regroupées sous le même projet. Reprenez une discussion, examinez une action proposée ou arrêtez un tour sans changer de terminal.
- **Tableau des tâches.** Répartissez une tâche entre plusieurs îles et indiquez quelles affectations attendent les autres. Les tokens s’affichent en direct pour chaque affectation et pour la tâche entière.
- **Boîte de réception.** Réflexion silencieuse, commande lente et blocage probable sont des états distincts. Les approbations, les questions et le travail à vérifier arrivent dans la boîte de réception et en notifications système.
- **Points de contrôle Git fantômes.** Comparez un projet avant et après un tour, et prévisualisez une restauration avant de l’appliquer. Les instantanés sont stockés dans le dossier de données de CoopLand, pas dans l’historique Git du projet.
- **Accusés de remise.** Si CoopLand ne peut pas confirmer qu’un rapport ou une passation est arrivé avant un redémarrage, il ne le renvoie pas automatiquement. Consultez l’accusé, puis décidez.

### Utilisation et quotas

![Statistiques : utilisation quotidienne et tokens par île et par modèle.](docs/images/usage-statistics.png)

- **Quotas et coûts.** Consultez les limites signalées par chaque CLI avant de répartir le travail, et vérifiez les tours terminés dans le registre d’utilisation. Les coûts signalés par une CLI, les estimations et les tours sans tarif sont présentés séparément.
- **Statistiques et chronologie.** Les totaux quotidiens et la répartition par île et par modèle montrent où sont partis les tokens. La chronologie de la tâche indique quand chaque affectation a tourné et quand elle a attendu.

### Langues

L’interface est disponible en chinois traditionnel, chinois simplifié, anglais, français, allemand, espagnol, japonais et coréen. Au premier lancement, elle suit la langue du système ; vous pouvez la changer à tout moment dans les réglages.

## Confidentialité et limites

- CoopLand fonctionne en local, sans télémétrie. Il lance vos CLI installées et lit leur sortie ; chaque CLI se connecte à son propre fournisseur.
- CoopLand ne lit, ne conserve et n’extrait aucune clé ni aucun identifiant de connexion, et ne modifie pas les fichiers de configuration des CLI. Les îles DeepSeek, GLM et Kimi qui passent par Claude Code ont chacune leur propre fichier de configuration. Vous y collez la clé, et CoopLand ne le lit jamais.
- La coopération entre îles utilise un serveur local qui écoute uniquement sur 127.0.0.1 et ne répond qu’aux conversations de CoopLand.
- CoopLand lit le dépôt Git du projet sans y écrire. Une restauration ne modifie que les fichiers de travail que vous approuvez.
- Windows x64 est entièrement pris en charge. La version macOS est une préversion : elle a été testée sur les machines de build macOS de GitHub, pas encore sur un vrai Mac. Aucune des deux versions ne se met à jour automatiquement. L’application signale un risque possible au regard des conditions d’utilisation lorsque vous vous connectez à Antigravity avec un abonnement AI Pro.

## Compiler depuis les sources

Installez Node.js 24 ou une version ultérieure. Dans le dossier du projet, exécutez `npm ci`, puis double-cliquez sur `啟動碼嶼.cmd`, ou exécutez `npm run build` puis `npm start`.

Pour le développement, `npm test` lance les tests unitaires, `npm run e2e` les parcours de bureau et `npm run l10n` les vérifications de traduction. Les tests utilisent de faux fournisseurs et n’appellent jamais de vraie CLI d’agent ni de service de modèle. `npm run pack:win` crée le zip portable pour Windows, et `npm run pack:mac` crée le zip de l’app macOS sur un Mac.

## Illustrations et licence

Le code source de CoopLand est sous [licence MIT](LICENSE). Certaines illustrations de personnages sont réservées à un usage non commercial. Certaines adaptations doivent être partagées dans les mêmes conditions. Les [crédits et conditions d’utilisation des illustrations](src/renderer/assets/island/CREDITS.md) indiquent notamment les contributions de [meow-ai-arena](https://github.com/chen-006/meow-ai-arena).

> Référence pour le design des personnages : 小叶子XIYZ (Bilibili) ; illustrations et réalisation : 喵了个猫了个咪了个猫.
