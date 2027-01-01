# <img src="build/icon.png" width="36" align="top" alt=""> CoopLand

[English](README.md) · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Español](README.es.md) · [日本語](README.ja.md) · **한국어**

CoopLand는 자주 쓰는 AI 코딩 도우미를 한 창에 모아 주는 데스크톱 앱입니다. Claude Code에 페이지 제작을 맡기고 Codex에 검토를 부탁해 보세요. 채팅창을 오가며 답변을 복사할 필요가 없습니다.

**1.5.0 다운로드** · [Windows x64](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-win-x64.zip) · macOS 미리 보기: [Apple Silicon](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-arm64.zip) / [Intel](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-x64.zip)

![Claude Code의 방 옆에서 바닷가 산책 안내 페이지를 만드는 대화](docs/images/island-chat.ko.png)

## 대화에서 완성된 파일까지

**아이디어 고르기.** 바닷가 산책 안내 페이지에 지도를 먼저 보여 줄까요, 길 안내를 먼저 보여 줄까요? ‘원탁 토론’에서 모델 두세 개가 각자 아이디어를 내고 서로의 제안을 익명으로 검토합니다. 마음에 드는 안을 고르세요.

**일 나누기.** 대화에서 ‘작업으로 전환’을 선택하세요. 한 도우미는 카페에서 등대까지 가는 길을 웹페이지로 만들고, 다른 도우미는 휴대폰에서 경사로 위치를 쉽게 찾을 수 있는지 확인합니다.

**파일 찾기.** 작업이 끝나면 ‘결과’를 누르세요. 폴더에서 최종 결과물로 지정한 `seaside-walk.html` 파일이 선택됩니다.

## 다시 섬으로

도우미마다 자기 섬이 있습니다. 답변이나 승인을 기다리는 일이 있으면 선착장 우편함에 불이 들어옵니다.

‘마을 광장’의 공원에 벤치를 놓아 보세요. 퇴근한 주민 두 명이 나란히 앉아 책을 읽는 모습을 볼지도 모릅니다. 주민 20명을 58가지 스타일로 꾸밀 수 있습니다.

<p align="center"><img src="docs/images/pixel-islands.ko.png" width="680" alt="선착장 주위에 떠 있는 Codex, Claude Code, DeepSeek, Gemini의 픽셀 아트 섬"></p>

## 시작하기

1. 명령줄 도구(CLI)는 **하나**만 있어도 됩니다. Claude Code, Codex, Antigravity, DeepSeek Harness 등에서 하나를 골라 설치하고 로그인하세요. 요금과 사용 한도는 각 서비스의 요금제를 따릅니다.
2. ZIP 파일 전체를 풀고 Windows 10/11 x64에서는 `CoopLand.exe`, macOS 12 이상에서는 `CoopLand.app`을 여세요.
3. 첫 화면에서 도우미를 고르세요. 도우미의 섬에 들어가 프로젝트 폴더를 선택하면 대화를 시작할 수 있습니다.

**업데이트하시나요?** 새 버전을 열기 전에 CoopLand를 완전히 종료하고 데이터 폴더 전체를 백업하세요.

<details>
<summary>다운로드 확인, Mac 버전 선택 및 도우미 추가</summary>

압축을 풀기 전에 ZIP 파일의 SHA-256 값을 [릴리스 노트](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0)와 비교하세요. 다르면 실행하지 마세요. Mac에서는 ‘이 Mac에 관하여’를 확인하세요. M 시리즈 칩은 Apple Silicon 버전, Intel 프로세서는 Intel 버전을 선택하면 됩니다.

Windows 버전은 서명되지 않아 처음 실행할 때 SmartScreen 경고가 표시될 수 있습니다. Mac 미리 보기 버전에는 임시 서명만 있습니다. Apple Developer ID 서명이나 공증이 없어 macOS가 첫 실행을 차단할 수 있습니다. 지금까지 Mac 테스트는 GitHub의 빌드 환경에서만 진행했습니다.

처음 검색할 때는 설치된 CLI 버전만 확인합니다. 도구를 대신 설치하거나 로그인 여부를 확인하지 않습니다. CLI를 찾지 못하면 ‘섬 설정’에서 실행 파일의 전체 경로를 입력하세요. Mac에서는 로그인 셸의 `PATH`도 확인합니다.

‘섬 추가’에서 Gemini CLI, Qwen Code, Qoder CLI, OpenCode, Kiro CLI, Kimi Code, Grok Build도 선택할 수 있습니다. 설정에서 화면 언어를 8개 중 하나로 바꿀 수 있습니다.

[업데이트](https://github.com/johnSaunders99/CoopLand/releases/latest)는 수동으로 진행합니다. ‘섬 설정 → 데이터 및 저장 공간’에서 현재 폴더를 확인하세요. 기본 위치는 Windows에서 `%APPDATA%\CoopLand`, macOS에서 `~/Library/Application Support/CoopLand`입니다. 이전 버전을 보관하고 새 버전은 다른 폴더에 압축을 푸세요.

</details>

<details>
<summary>공유되는 정보, 비용 및 파일 접근 권한</summary>

CoopLand는 대화와 설정을 이 기기에 저장하고 원격 측정 데이터를 보내지 않습니다. CLI 인증 정보도 읽거나 저장하지 않습니다. Claude Code를 통해 DeepSeek, GLM 또는 Kimi를 사용하려면 해당 섬의 별도 설정 파일에 본인의 API 키를 입력하세요. CoopLand는 이 파일을 읽지 않습니다.

섬 간 협업 서비스는 `127.0.0.1`에서 CoopLand 대화의 요청만 받습니다. 각 CLI는 요청 내용과 프로젝트 정보를 서비스 제공업체로 보낼 수 있습니다.

원탁 토론에서는 각 모델이 질문과 배경 정보를 받고, 제안을 공유해 서로 검토하며 각자의 사용 한도를 소모합니다. 그룹 대화도 토큰을 사용합니다. 주민 일기는 이 기기에만 남으며 모델로 전송되지 않습니다.

사용 내역에서는 CLI가 보고한 비용만 합산합니다. 남은 한도가 표시되지 않는다고 해서 모두 쓴 것은 아닙니다.

도우미는 파일을 바꾸고 명령을 실행할 수 있습니다. 작업을 맡기기 전에 권한을 확인하세요. Turbo를 켜면 해당 대화에서 권한 요청이 자동으로 승인됩니다. AI Pro로 Antigravity를 쓴다면 요금제 약관을 확인하세요.

‘결과’는 파일을 실행하지 않고 폴더에 표시만 합니다. Git이 설치돼 있으면 체크포인트로 변경 사항을 비교하고 복원 결과를 미리 볼 수 있습니다. 프로젝트 기록에 커밋이 추가되지는 않습니다.

</details>

<details>
<summary>소스에서 빌드하고 테스트하기</summary>

Node.js 24 이상에서 프로젝트 폴더를 열고 `npm ci`, `npm run build`, `npm start`를 차례로 실행하세요. Windows에서는 `npm ci` 다음에 [시작 스크립트](啟動碼嶼.cmd)를 사용해도 됩니다.

`npm test`는 단위 테스트를, `npm run e2e`는 데스크톱 작업 흐름을, `npm run l10n`은 번역을 확인합니다. 테스트에는 모의 제공업체를 사용합니다. ZIP 파일을 만들려면 Windows에서 `npm run pack:win`, Mac에서 `npm run pack:mac`을 실행하세요.

</details>

## 아트와 라이선스

CoopLand 소스 코드에는 [MIT 라이선스](LICENSE)가 적용됩니다. 일부 캐릭터 이미지는 비상업적 용도로만 사용할 수 있으며, 일부 이미지를 수정해 공유할 때는 같은 조건을 적용해야 합니다. [meow-ai-arena](https://github.com/chen-006/meow-ai-arena) 등 각 이미지의 출처는 [아트 출처와 이용 조건](src/renderer/assets/island/CREDITS.md)에서 확인하세요.

> 캐릭터 디자인 참고: 小叶子XIYZ (Bilibili); 아트 및 제작: 喵了个猫了个咪了个猫
