# 유물 길찾기

한 팀이 공유 미로의 탐사대를 움직여 유물 세 개를 모은 뒤 출구에 도착합니다. 이동과 유물 수집 상태는 SQLite에 저장됩니다.

## 로컬 실행

```sh
DB_PATH="$(mktemp -d)/db.sqlite" npm start
npm test
```

브라우저에서 `http://localhost:8080`을 열고 미로의 밝은 칸을 누르거나 방향키로 이동합니다.

## T1 지문

각 시험 단계에서 승인 및 운영 릴리스를 확인한 다음, 해당 시점 이름과 기록 경로를 지정합니다.

```sh
node scripts/t1-fingerprint.js after_launch "$HOME/.codex/task-checkpoints/k12-p2-quest" S0
```

시점은 `after_launch`, `after_modify`, `before_expand`, `after_expand`, `after_revert`입니다. 스크립트는 허용 열을 정렬해 읽고, 줄바꿈 없는 UTF-8 JSON 배열과 SHA-256을 함께 기록합니다. 데이터 세대 인수는 확정된 마이그레이션 또는 운영 증거에 따라 지정하며 생략 시 `null`로 기록합니다.
