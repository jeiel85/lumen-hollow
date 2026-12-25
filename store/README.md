# 플레이 스토어 등록 자료

Lumen Hollow 안드로이드 앱(`com.jeiel85.lumenhollow`)을 Play Console에 등록할 때 쓰는 문구·답안·그래픽이다(이슈 #52, 추적 #61). 빌드·서명은 [../android/README.md](../android/README.md).

| 파일 | 쓰는 곳 |
|---|---|
| [listing.md](listing.md) | 스토어 등록정보: 앱 이름, 간단한·자세한 설명, 카테고리, 연락처, 그래픽 목록 |
| [app-content.md](app-content.md) | 앱 콘텐츠 신고: 개인정보처리방침, 광고, 앱 액세스, 콘텐츠 등급(IARC), 타겟층, 데이터 보안 |
| `graphics/` | 앱 아이콘 512, 대표 그래픽 1024×500 (`python -X utf8 store/graphics.py`로 다시 만든다) |
| `screenshots/` | 실제 게임 화면 스크린샷 — 휴대폰 세로 1080×1920, 가로 1920×1080 (`node store/shoot.mjs [url]`, 저장소를 정적 서버로 띄운 뒤) |
| [../privacy.html](../privacy.html) | 개인정보처리방침. 웹판과 함께 배포되어 `https://jeiel85.github.io/lumen-hollow/privacy.html` |

이 폴더는 웹판 배포에 들어가지 않는다(`.github/workflows/pages.yml`의 복사 목록 밖).

## 비공개 테스트까지 순서

1~4는 2026-12-25에 마쳤다. Play 앱 ID는 `4972427309727470033`(개발자 계정 EL Studio)이다.

1. Play Console에서 앱 만들기: 앱 이름 `Lumen Hollow: 빛으로 버티는 밤`, 기본 언어 한국어, 게임, 무료.
2. 앱 콘텐츠: [app-content.md](app-content.md)대로 답한다. 실제로 낸 값과 받은 등급도 그 문서에 있다.
3. 스토어 등록정보: [listing.md](listing.md)의 문구와 그래픽을 넣는다. 한국어(기본)와 영어(en-US)를 넣었다. 영어판 스크린샷은 파일 이름이 한국어판과 같아, 애셋 라이브러리에서 섞이지 않게 `-en`을 붙인 사본으로 올렸다.
4. 테스트 → 비공개 테스트(Alpha 트랙): 국가 178곳, 테스터는 구글 그룹 하나(주소는 트랙의 테스터 탭에 있다), 의견 주소 jeiel85@gmail.com. v0.25.3(versionCode 13) 결제 잠금 끈 빌드(`lumen-hollow-0.25.3-paywall-off.aab`)를 올렸다.
5. 검토가 끝나면 테스터에게 참여 링크(`https://play.google.com/apps/testing/com.jeiel85.lumenhollow`)를 보내고, 12명 이상이 14일 연속 참여하도록 한다. 그동안 사전 출시 보고서(실기기 자동 실행)를 본다 — #53. 테스터 모으기(구글 그룹)·안내문·Threads 모집 글 초안·테스트 동안 볼 수치는 [testing.md](testing.md).

### 다음 버전 올리기

새 버전은 Play Developer API로 올릴 수 있다(업로드용 서비스 계정에 이 앱의 테스트 트랙·프로덕션 출시 권한을 주었다). 업로드 키로 서명한 AAB를 만들고(`android/README.md`), 서명 지문이 그 문서의 업로드 키 SHA-256과 같은지 확인한 뒤, 출시 노트를 한국어·영어 각 500자 이하로 적어 Alpha 트랙에 올린다. 같은 versionCode는 다시 올릴 수 없다.

스토어 등록정보·앱 콘텐츠 신고·테스터 목록은 API로 바꾸지 못하므로 Play Console 화면에서 한다. 결제 잠금을 켠 빌드로 바꿀 때는 올리기 전에 [app-content.md](app-content.md)의 '앱 액세스 권한'을 고친다.
