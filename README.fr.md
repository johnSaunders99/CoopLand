# <img src="build/icon.png" width="36" align="top" alt=""> CoopLand

[English](README.md) · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md) · **Français** · [Deutsch](README.de.md) · [Español](README.es.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

CoopLand réunit vos assistants de programmation IA dans une même fenêtre. Demandez à Claude Code de créer une page et à Codex de la relire, sans copier les réponses d’une conversation à l’autre.

**Télécharger la version 1.5.0** · [Windows x64](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-win-x64.zip) · macOS en préversion : [puce Apple](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-arm64.zip) / [Intel](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-x64.zip)

![À côté de la chambre de Claude Code, une conversation sur une promenade en bord de mer](docs/images/island-chat.fr.png)

## De la conversation au fichier final

**Comparer les idées.** Pour une balade en bord de mer, faut-il montrer la carte ou les étapes en premier ? À la **Table ronde**, deux ou trois modèles font chacun une proposition, puis évaluent celles des autres à l’aveugle. À vous de choisir.

**Répartir le travail.** Dans la conversation, choisissez **Convertir en tâche**. Un assistant prépare la page du parcours entre le café et le phare. Un autre vérifie qu’on repère facilement la rampe d’accès sur un téléphone.

**Retrouver le fichier.** Désignez `seaside-walk.html` comme livrable final. Une fois le guide prêt, cliquez sur **Résultats** pour le voir dans son dossier.

## Retour sur les îles

Chaque assistant a son île. Quand l’un d’eux attend votre réponse ou votre accord, la boîte aux lettres du ponton s’allume.

Sur la **Place du village**, installez un banc dans le parc. Vous y croiserez peut-être deux habitants en pleine lecture après le travail. Les 20 habitants ont le choix entre 58 tenues.

<p align="center"><img src="docs/images/pixel-islands.fr.png" width="680" alt="Les îles de Codex, Claude Code, DeepSeek et Gemini autour du ponton, en pixel art"></p>

## Premiers pas

1. Un outil en ligne de commande (CLI) suffit. Installez Claude Code, Codex, Antigravity ou DeepSeek Harness et connectez-vous. Les tarifs et limites de votre fournisseur s’appliquent.
2. Décompressez toute l’archive ZIP. Ouvrez `CoopLand.exe` sous Windows 10/11 x64 ou `CoopLand.app` sous macOS 12 ou version ultérieure.
3. Choisissez un assistant à l’accueil. Rendez-vous sur son île et sélectionnez le dossier d’un projet pour lancer la discussion.

**Vous mettez CoopLand à jour ?** Quittez l’application et sauvegardez tout le dossier de données avant d’ouvrir la nouvelle version.

<details>
<summary>Vérifier le téléchargement, choisir la version Mac et ajouter des assistants</summary>

Avant de décompresser le ZIP, comparez son empreinte SHA-256 à celle des [notes de version](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0). En cas de différence, ne lancez pas l’application. Sur Mac, « À propos de ce Mac » vous indique si vous avez une puce Apple de série M ou un processeur Intel.

La version Windows n’est pas signée. SmartScreen peut afficher un avertissement au premier lancement. La préversion Mac porte une signature ad hoc, sans Apple Developer ID ni notarisation. macOS peut bloquer le premier lancement. Les tests sur Mac n’ont été effectués que sur les machines de compilation de GitHub.

Au démarrage, CoopLand vérifie la version des CLI présentes, sans rien installer ni vérifier votre connexion au compte. Si un outil manque à l’appel, indiquez son chemin complet dans **Réglages des îles**. Sur Mac, CoopLand consulte aussi le `PATH` de votre shell de connexion.

**Ajouter une île** propose aussi Gemini CLI, Qwen Code, Qoder CLI, OpenCode, Kiro CLI, Kimi Code et Grok Build. Vous pouvez choisir parmi huit langues dans les réglages.

Les [mises à jour](https://github.com/johnSaunders99/CoopLand/releases/latest) sont manuelles. Le dossier actif figure dans **Réglages des îles → Données et stockage**. Par défaut : `%APPDATA%\CoopLand` sous Windows et `~/Library/Application Support/CoopLand` sous macOS. Conservez l’ancienne version et décompressez la nouvelle à part.

</details>

<details>
<summary>Confidentialité, coûts et accès aux fichiers</summary>

CoopLand enregistre vos conversations et réglages sur cet appareil, n’envoie aucune télémétrie et ne lit ni ne conserve les identifiants des CLI. Pour utiliser DeepSeek, GLM ou Kimi via Claude Code, placez votre clé API dans le fichier de configuration propre à l’île. CoopLand ne lit pas ce fichier.

Le service local de collaboration entre îles écoute uniquement sur `127.0.0.1` et ne répond qu’aux conversations de CoopLand. Les CLI peuvent envoyer vos demandes et des informations sur le projet à leurs fournisseurs.

À la table ronde, chaque modèle reçoit la question et son contexte, partage sa proposition pour évaluation et utilise son propre quota. Les discussions de groupe consomment aussi des jetons. Le journal des habitants reste sur cet appareil et n’est pas envoyé aux modèles.

Le total des coûts ne tient compte que des montants signalés par la CLI. L’absence de données sur un quota ne signifie pas qu’il est épuisé.

Vérifiez les autorisations avant de répartir les tâches. Les assistants peuvent modifier des fichiers et exécuter des commandes. **Turbo** accepte automatiquement les demandes d’autorisation dans cette conversation. Pour Antigravity avec AI Pro, consultez les conditions de votre abonnement.

**Résultats** affiche le fichier dans son dossier sans l’exécuter. Si Git est installé, les points de contrôle permettent de comparer les modifications et de prévisualiser une restauration sans ajouter de commit à l’historique du projet.

</details>

<details>
<summary>Compiler depuis les sources et lancer les tests</summary>

Avec Node.js 24 ou version ultérieure, exécutez `npm ci`, `npm run build` puis `npm start` dans le dossier du projet. Sous Windows, vous pouvez aussi utiliser le [script de lancement](啟動碼嶼.cmd) après `npm ci`.

`npm test` lance les tests unitaires, `npm run e2e` teste les parcours dans l’application et `npm run l10n` vérifie les traductions. Les tests utilisent des fournisseurs simulés. Pour créer un ZIP, exécutez `npm run pack:win` sous Windows ou `npm run pack:mac` sur Mac.

</details>

## Illustrations et licence

Le code source de CoopLand est sous [licence MIT](LICENSE). Certaines illustrations de personnages sont réservées à un usage non commercial. Certaines adaptations doivent être partagées dans les mêmes conditions. Les [crédits et conditions d’utilisation des illustrations](src/renderer/assets/island/CREDITS.md) indiquent notamment les contributions de [meow-ai-arena](https://github.com/chen-006/meow-ai-arena).

> Référence pour le design des personnages : 小叶子XIYZ (Bilibili) ; illustrations et réalisation : 喵了个猫了个咪了个猫.
