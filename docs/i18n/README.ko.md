<div align="center">
  <h1>FloCafe</h1>
  <p>
    <a href="../../README.md">English</a> ·
    <a href="README.es.md">Español</a> ·
    <a href="README.pt.md">Português</a> ·
    <a href="README.fr.md">Français</a> ·
    <a href="README.de.md">Deutsch</a> ·
    <a href="README.it.md">Italiano</a> ·
    <a href="README.tr.md">Türkçe</a> ·
    <a href="README.ru.md">Русский</a> ·
    <a href="README.hi.md">हिन्दी</a> ·
    <a href="README.bn.md">বাংলা</a> ·
    <a href="README.zh-CN.md">简体中文</a> ·
    <a href="README.zh-TW.md">繁體中文</a> ·
    <a href="README.ja.md">日本語</a> ·
    <strong>한국어</strong> ·
    <a href="README.id.md">Bahasa Indonesia</a> ·
    <a href="README.vi.md">Tiếng Việt</a> ·
    <a href="README.th.md">ไทย</a> ·
    <a href="README.fil.md">Filipino</a> ·
    <a href="README.ar.md">العربية</a> ·
    <a href="README.ur.md">اردو</a>
  </p>
  <p><sub>앱 UI는 데스크톱과 웹에서 <a href="../../docs/architecture/internationalization.md">32개 언어</a>를 지원합니다.</sub></p>
  <p><strong>카페, 레스토랑, 소규모 주방을 위한 무료 오픈소스 오프라인 우선 POS 시스템.</strong></p>
  <p>
    <a href="https://flopos.com">웹사이트</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">다운로드</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">버그 제보</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="최신 릴리스"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="총 다운로드"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="MIT 라이선스"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows, macOS, Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="CI 상태"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="카페 메뉴, 사이드 내비게이션 바, 오픈된 근무 시프트 상태, 진행 중인 매장 주문을 보여주는 FloCafe POS 화면" width="100%">
</p>

FloCafe는 매장의 컴퓨터에서 직접 실행됩니다. 주문, 고객, 영수증, 재고, 백업 데이터가 로컬 SQLite 데이터베이스에 저장되므로 인터넷 연결이 없어도 카운터 결제, 주방 디스플레이, 영수증 출력이 끊기지 않고 동작합니다. 핵심 POS 운영에 클라우드 계정이 필요하지 않습니다. Google Drive 및 Dropbox 백업, WhatsApp 영수증 전송 및 자동화, 테이블 QR 및 온라인 주문, FloConnect 모바일 실시간 리포트, 선택형 AI 어시스턴트, 클라우드 리포트 같은 네트워크 기능은 직접 활성화하기 전까지 꺼져 있습니다.

## FloCafe 다운로드

[GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases)에서 최신 설치 파일을 다운로드하거나 각 플랫폼의 앱 스토어에서 설치하세요:

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="Mac App Store에서 다운로드">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="Microsoft Store에서 다운로드">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="Snap Store에서 설치">
  </a>
</p>

릴리스에는 Windows 설치 프로그램, macOS DMG, Linux용 AppImage, `.deb`, `.rpm`, Snap 패키지가 포함됩니다. Linux 패키지별 설치·업데이트 방식, FUSE 설정, 프린터 권한, 시스템 트레이 동작은 [Linux 설치 및 지원](../../docs/linux.md) 문서를 참고하세요.

### 시스템 요구 사항

| 항목 | 최소 사양 |
| --- | --- |
| 운영체제 | Windows 10+, macOS 12+ 또는 지원되는 최신 Linux 배포판 - 64비트 전용(x64 또는 arm64) |
| 메모리 | 4 GB RAM |
| 저장 공간 | 여유 공간 500 MB 및 로컬 백업용 추가 공간 |

Node.js는 FloCafe 개발 시에만 필요하며 패키징된 릴리스를 실행할 때는 필요하지 않습니다.

FloCafe는 32비트 설치 프로그램을 제공하지 않습니다. 32비트 OS만 실행할 수 있는 단말기라도 데스크톱 앱을 설치하지 않고 LAN의 경량 브라우저로 활용할 수 있습니다:

- **보조 화면 또는 추가 POS 단말:** LAN으로 제공되는 직원 주문 앱(Server App) 또는 브라우저 POS를 엽니다.
- **KDS 주방 스테이션:** 앱의 정보 대화상자에 표시되는 KDS URL을 엽니다(macOS: 앱 메뉴, Windows/Linux: **도움말**). KDS는 `KDS_PORT`로 설정할 수 있는 별도 LAN 포트에서 동작합니다.
- **고객 주문 현황판:** LAN에서 `/customer-display`로 보조 화면을 페어링해 조리 중 및 픽업 준비 완료 주문 번호를 표시합니다.

<details>
<summary>직접 다운로드 빌드 제거</summary>

Mac App Store 및 Microsoft Store에서 설치한 앱은 해당 스토어나 운영체제에서 제거해야 합니다.

```sh
# macOS
curl -fsSL https://github.com/FreeOpenSourcePOS/FloCafe/releases/latest/download/uninstall-macos.sh -o uninstall-macos.sh
chmod +x uninstall-macos.sh
./uninstall-macos.sh
```

```powershell
# Windows PowerShell
irm https://github.com/FreeOpenSourcePOS/FloCafe/releases/latest/download/uninstall-windows.ps1 -OutFile uninstall-windows.ps1
powershell -ExecutionPolicy Bypass -File .\uninstall-windows.ps1
```

두 스크립트 모두 앱 데이터 유지 여부를 묻습니다. 로컬 데이터베이스와 백업을 완전히 삭제할 의도가 아니라면 데이터 삭제 옵션을 선택하지 마세요.

</details>

## 주요 기능

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>고속 카운터 POS 결제</h3>
      <p>피크 타임에 최적화된 터치 및 키보드 친화적 결제 화면. 카테고리 필터링, 매장 식사·포장·배달·온라인 주문 전환, 장바구니 보류, 선택형 테이블 우선 홈 화면, 빠른 현금·카드 결제를 지원합니다.</p>
      <p><a href="https://flopos.com/documentation/getting-started">시작 가이드 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="장바구니 항목 선택과 현금 결제 확인을 보여주는 FloCafe 카운터 POS 결제 흐름" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>옵션, 토핑 및 추가 항목 수량</h3>
      <p>모든 음료와 메뉴에 사이즈 옵션, 필수/선택 옵션 그룹, 항목별 추가 수량(우유 변경, 샷 추가, 시럽), 개별 가격 수정, 주방 요청 메모를 세밀하게 지정할 수 있습니다.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="음료 사이즈, 오트 밀크, 에스프레소 샷 추가를 선택하는 FloCafe 옵션 선택 화면" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>실시간 주방 디스플레이(KDS)</h3>
      <p>독립형 LAN 주문 보드로 주방 직원과 바리스타의 작업을 조율합니다. 칸반 또는 탭 보기에서 대기·조리 중·완료 단계로 주문을 이동하고, 스테이션·카테고리별 라우팅, 조리 타이머, 소리 알림을 제공합니다.</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">주방 디스플레이 가이드 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="조리 단계별로 주문을 추적하는 FloCafe 독립형 주방 디스플레이 칸반 보드" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>시각적 테이블 및 인터랙티브 홀 배치도</h3>
      <p>드래그 앤 드롭으로 여러 층과 구역의 테이블을 배치하세요. 빈 테이블, 이용 중, 예약 상태를 한눈에 파악하고 체류 시간 확인, 테이블 이동, 원탭 주문서 열기를 지원합니다.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="실시간 테이블 점유 상태를 보여주는 FloCafe 인터랙티브 홀 배치도" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>모바일 테이블 주문 앱</h3>
      <p>LAN 포트 <code>3003</code>을 통해 스마트폰이나 태블릿에서 바로 테이블 주문을 받으세요. 직원이 메뉴를 탐색하고 옵션과 주방 메모를 입력해 주방으로 즉시 전송할 수 있습니다.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="테이블 옆에서 주문을 입력하는 FloCafe 모바일 직원용 주문 앱" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>분할 결제 및 복합 수단 정산</h3>
      <p>인원별 균등 분할 또는 품목별 영수증 분리를 지원하며, 단일 주문에 현금, 카드, 사용자 지정 결제 수단, 포인트 사용을 함께 적용해 잔액과 거스름돈을 자동 계산합니다.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="여러 결제자와 결제 수단으로 금액을 나누는 FloCafe 분할 결제 모달" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>온라인 및 테이블 QR 주문 수신함</h3>
      <p>오픈소스 <a href="../../gateway/README.md">주문 게이트웨이</a>로 테이블 QR 코드나 자체 도메인에서 고객 주문을 받으세요. 들어온 주문과 직원·계산서 호출을 검토·수정해 POS에 수락하고, 온라인 결제 또는 수동 확인 결제 링크 및 QR(UPI, PIX, PromptPay)을 제공할 수 있습니다.</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">주문 게이트웨이 가이드 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="유입 주문과 테이블 호출 알림을 보여주는 FloCafe 온라인 및 QR 주문 수신함" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>매출 대시보드, 시프트 마감 및 Z-리포트</h3>
      <p>일별·월별·기간별 매출, 주문 추이, 인기 메뉴, 결제 수단별 비중을 추적하세요. 시프트별 및 일일 마감 정산, 출력 또는 WhatsApp Z-리포트, 회계 정산용 XLSX·CSV·PDF 내보내기를 지원합니다.</p>
      <p><a href="../../docs/reference/daily-sales-export.md">일일 매출 내보내기 레퍼런스 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="매출 지표, 시간대별 차트, 시프트 제어, 회계 내보내기를 보여주는 FloCafe 매출 대시보드" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>식자재, 레시피 및 재고 관리</h3>
      <p>원재료와 소모품을 부족 알림과 함께 관리하고, 상품 및 옵션에 레시피와 사용 배수를 연결해 판매 시 자동 차감하며 입고, 폐기, 수동 재고 조정을 기록할 수 있습니다.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="식자재, 레시피 분량, 재고 이동 내역을 관리하는 FloCafe 재고 화면" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>감열 영수증 및 주방 주문서 출력</h3>
      <p>USB, LAN TCP, OS 인쇄 대기열, WebUSB를 통해 58mm·80mm 감열 및 도트 프린터로 영수증, 세금 계산서, Z-리포트, 주방 주문서(KOT)를 출력합니다. 이중 언어 레이아웃, 로고, 복합 문자 래스터 출력, 사용자 지정 템플릿을 지원합니다.</p>
      <p><a href="https://flopos.com/documentation/printers">프린터 설정 가이드 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="58mm 및 80mm 영수증과 주방 주문서를 점검하는 FloCafe 감열 프린터 테스트 화면" width="100%">
      </picture>
    </td>
  </tr>
</table>

### 기본 포함된 추가 기능

- **오프라인 우선 아키텍처 및 오프라인 모드:** 자동 마이그레이션과 장애 시 안전 차단(fail-closed)을 갖춘 로컬 SQLite 저장소, 그리고 LAN 기기 동작은 유지하면서 모든 선택형 외부 통신을 즉시 중단하는 오프라인 모드 스위치를 제공합니다.
- **고객 주문 현황판(`/customer-display`):** 보안 토큰으로 연결된 LAN 보조 화면에 조리 중 및 픽업 준비 완료 주문 번호를 실시간 표시합니다.
- **데모 모드 및 가이드 투어:** 직원 교육을 위한 격리된 [데모 모드](../../docs/architecture/demo-mode.md)(샘플 카페 또는 매장 메뉴 복사본을 가상 프린터와 함께 실행)와 대화형 가이드 투어 및 시작 체크리스트를 포함합니다.
- **선택형 AI 어시스턴트:** 기본값은 꺼짐이며, OpenRouter, OpenAI 호환 HTTPS 엔드포인트 또는 LAN 로컬 모델과 연동해 검토·실행 취소가 가능한 메뉴·문구 제안을 생성합니다. 결제, 환불, 직원 권한에는 접근할 수 없습니다. [AI 어시스턴트](../../docs/architecture/ai-assistant.md)를 참고하세요.
- **FloConnect 모바일 실시간 리포트:** QR 코드나 인증 코드로 점주 휴대폰을 페어링해 POS를 인터넷에 노출하지 않고 종단간 암호화(`AES-256-GCM`)된 실시간 매출·시간대·품목·결제 리포트를 확인합니다. [FloConnect 프로토콜](../../docs/reference/connect-protocol.md)을 참고하세요.
- **통합 백업 및 Google Drive QR 메뉴:** 마이그레이션 전 자동 스냅샷, 로컬 안전 복사본, 예약된 Google Drive·Dropbox 클라우드 백업, 원클릭 Google Drive QR PDF 메뉴 게시를 지원합니다.
- **WhatsApp 영수증 및 자동화:** 디지털 영수증 전송, 점주용 일일 마감 Z-리포트 자동 발송, 방해 금지 시간·주간 한도·자동 수신 거부를 지원하는 고객 후속 메시지를 설정할 수 있습니다.
- **안전한 LAN HTTPS:** 내장 로컬 인증 기관(CA)과 안내형 신뢰 설정(`/trust`)을 통해 외부 프록시 없이 LAN 브라우저에서 HTTPS 기반 WebUSB 직접 감열 인쇄를 사용할 수 있습니다.
- **세밀한 역할·권한 및 감사 로그:** 점주, 매니저, 캐셔, 서버, 셰프 역할과 사용자 지정 권한, 마스터 PIN 보호, PIN 빠른 전환, 검색 가능한 전체 감사 이력을 제공합니다.
- **멀티 카운터, 예약 주문 및 지출 관리:** LAN 내 주문·결제 단말 분리, 미래 시간 예약 주문, 지출 기록, 고객 CRM 및 적립 포인트, 강조 색상이 있는 다크 모드, 웹훅 지원 로컬 Integration API를 포함합니다.
- **글로벌 현지화 및 서명된 세금 팩:** 32개 UI 언어(아랍어·페르시아어·우르두어 RTL 포함), 153개 통화를 다루는 245개 국가 프로필, 서명된 데이터 전용 세금 팩, 로컬 수동 세율 규칙 엔진을 제공합니다.

## 프로젝트 상태

FloCafe는 활발히 개발되고 있으며 실제 매장에서 운영되고 있습니다. 명시적인 정방향 데이터베이스 마이그레이션, 마이그레이션 전 백업, 재해 복구 절차를 통해 고객 데이터와 업그레이드 안전성을 최우선으로 관리합니다. 프로젝트가 성숙함에 따라 일부 내부 및 연동 계약은 계속 발전할 수 있습니다.

## 설계 단계부터 오프라인 우선

핵심 POS 업무와 로컬 데이터는 오프라인 우선으로 동작합니다. 주문 입력, 결제, KDS 연동, 재고 추적, 영수증 출력은 인터넷 연결이나 외부 클라우드 서비스에 의존하지 않습니다.

- **데이터 위치:** SQLite 데이터베이스와 로컬 백업은 앱 실행 파일과 분리된 운영체제 사용자 데이터 폴더에 저장됩니다. 일반 업데이트로는 삭제되지 않으며, 재설치·기기 이전·배포 채널 변경 전에는 수동 백업을 권장합니다.
- **마이그레이션 전 백업:** 스키마 마이그레이션 실행 전 타임스탬프가 포함된 데이터베이스 백업을 자동으로 생성합니다.
- **선택형 네트워크 기능:** Google Drive 및 Dropbox 백업, WhatsApp 발송, 온라인 주문 게이트웨이, FloConnect 실시간 리포트, AI 어시스턴트, 클라우드 리포트는 점주가 명시적으로 설정하고 활성화한 경우에만 네트워크 통신을 수행합니다.

## 언어 및 지역 지원

FloCafe는 32개 언어의 UI 번역을 제공합니다(아랍어·페르시아어·우르두어 RTL 지원 포함). UI 언어는 매장의 국가, 통화, 세금 규칙과 독립적으로 설정됩니다. 번역 기여나 새 언어 추가 방법은 [국제화 및 번역 가이드](../../docs/architecture/internationalization.md)를 참고하세요.

FloCafe는 153개 통화를 지원하는 245개 국가 프로필을 포함하며, 설정에서 시간대를 자유롭게 변경할 수 있습니다. 전체 목록은 [README.md](../../README.md#languages-and-regional-support)에서 확인할 수 있습니다.

## 세금 지원

FloCafe는 범용 세금 계산 엔진을 내장하고 있으며, 지역별 규칙·세금 카테고리·반올림 정책을 담은 서명된 버전 관리 데이터 전용 국가 세금 팩과 로컬 수동 세금 규칙 설정을 모두 지원합니다.

> **안내:** FloCafe는 소프트웨어이며 법률 또는 세무 자문이 아닙니다. 세금 팩과 설정 도구만으로 현지 규정 준수가 인증되지는 않으며, 사업장에 적용되는 법적 요구 사항을 확인할 책임은 운영자에게 있습니다.

세금 팩 작성, 검증 및 스키마 정보는 [세금 팩 개발자 가이드](../../docs/reference/tax-packs.md)를 참고하세요.

## 개발

로컬 개발 환경에는 Node.js 22.22.2 이상이 필요합니다:

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev`는 점유된 개발 포트를 정리하고 정적 프론트엔드와 TypeScript 백엔드를 빌드한 뒤 Electron을 실행합니다. 유용한 스크립트: `npm run lint`, `npm test`, `npm run test:e2e:browser`, `npm run i18n:check`, `npm run docs:check`.

### 아키텍처

```text
Electron 메인 프로세스
├── Express API, 정적 POS UI 및 WebSocket           :3001 (+ 선택형 LAN HTTPS)
├── 독립형 주방 디스플레이 서버(KDS)                 :3002 (+ 선택형 LAN HTTPS)
├── 직원 주문 앱 프록시 서버(Server App)             :3003 (+ 선택형 LAN HTTPS)
├── SQLite 데이터베이스, 마이그레이션, 인쇄 및 선택형 AI / 백업 서비스
└── 아웃바운드 전용 커넥터(주문 게이트웨이 및 FloConnect 릴레이, 기본 꺼짐)
                 ↕ HTTP 및 WebSocket
Next.js 16 / React 19 렌더러
└── 정적 내보내기(데스크톱), Zustand 클라이언트 상태, 32개 로케일
```

독립형 레퍼런스 주문 게이트웨이는 [`gateway/`](../../gateway/README.md)에, `main/`과 `frontend/`가 공유하는 무의존성 순수 인쇄 커널은 [`shared/print/`](../../shared/print/README.md)에 있습니다. 상세한 개발 절차, 코딩 규칙 및 테스트 방법은 [CONTRIBUTING.md](../../CONTRIBUTING.md)를 참고하세요.

## 기여하기

기여를 환영합니다. 작업을 시작하기 전에 [CONTRIBUTING.md](../../CONTRIBUTING.md)를 확인하세요:

- **작은 버그 수정, 문서 개선 및 집중 테스트**는 자유롭게 시작할 수 있습니다.
- **새 기능, 데이터베이스 스키마 변경 및 아키텍처 리팩터링**은 구현 전 메인테이너와 논의하고 승인을 받아야 합니다.

## 도움말 및 문서

- **문서 목차:** [docs/README.md](../../docs/README.md)
- **프린터 가이드 및 문제 해결:** [docs/printers.md](../../docs/printers.md)
- **Linux 설치 및 지원:** [docs/linux.md](../../docs/linux.md)
- **국제화 및 번역:** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **데모 모드:** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **온라인 주문 게이트웨이:** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **온라인 결제 아키텍처:** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Google Drive 및 Dropbox 백업 설정:** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **버그 제보 및 기능 제안:** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **일반 질문 및 아이디어:** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## 라이선스

FloCafe는 [MIT 라이선스](../../LICENSE) 하에 배포되는 오픈소스 소프트웨어입니다.
