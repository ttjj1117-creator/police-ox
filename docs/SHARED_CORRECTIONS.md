# 기존 계정의 비공개 정정본 수신

독립 검수와 격리 반입 검사를 마친 비공개 자료의 exact releaseId만 approvedCorrectionReleases에 등록한다. 목록 등록은 서버 자료 활성화와 별개이며, 코드 배포를 확인한 뒤 기존 비공개 root pointer를 마지막에 전환한다.

## 기본 경로: 기존 두 파일 재사용

기본 채널은 기존 police-ox-shared/current.json과 releases/<releaseId>/questions.json.gz, explanations.json.gz다. 새 Storage 경로나 읽기 권한을 만들지 않는다. 기존 manifest의 version1·두 파일 bytes/SHA·두 SHA를 콜론으로 연결한 releaseId 계산을 그대로 쓴다.

질문 파일은 기존 packages 배열과 선택 필드 correctionPlan이다. 새 계정은 packages만 읽고, 기존 계정 정정은 엄격한 plan을 따로 검사한다. 코드에 승인된 exact root release만 정정할 수 있다. source package 전체를 검증하되 plan에 열거한 패키지만 정정하고, 같이 들어 있는 새 경위 자료를 이 경로가 자동으로 추가하지 않는다. 새 경위 추가와 기존 문항 정정의 marker/승인은 별개다.

기존 authenticated GET, 계정 토큰, no-store, redirect 차단, 압축 크기·해시·해제128MiB 제한을 유지한다. 기존 버킷의 비공개/허용 학습자 제한을 완화하지 않는다. 구버전 앱은 새 envelope를 거부할 수 있으므로 앱을 먼저 갱신하고 최종 자료 pointer는 마지막에 활성화해야 한다.

## 정정 계획과 보존

police-shared-correction-plan/version1에 모든 대상 질문·패키지의 이전/다음 canonical SHA, 수정 종류, baseline/rebound 해설 패키지 SHA와 결합 쌍을 명시한다. 공개 코드에는 실제 문제·해설·개인 자료를 넣지 않고 승인된 release hash만 넣는다.

- 이전 hash와 다르면 개인 수정으로 보고 전체 정정을 중단한다. 이미 다음 hash인 경우는 다른 기기에서 받은 이행으로 인정한다. 누락 문항·패키지를 새 추가로 가장하지 않는다.
- 공백은 revision 증가/gradingRevision 유지와 text의 Unicode 공백 외 모든 값 동일 검사다. 가·나·다·라 보기 분리와 열 제목을 선택지 labels로 바꾸는 4×4 표 구조 정정은 별도 종류다. 두 구조 예외는 text 미checked의 보류 경위에만 적용하며 문항·채점 revision을 각각1 증가시킨다. 활성 문항, 셀/순서/발문/선택지/정답/QA/출처 변경을 허용하지 않는다.
- 삭제 정의·표시·패키지 tombstone을 보존한다. 개인 해설 패키지의 같은 ID 다른 내용은 거부한다.
- baseline 해설을 남기고 별도 패키지/레코드 ID로 rebound를 추가한다. 문장·근거·원본 이미지·판정·선택자·검수 상태를 보존하며 현재 원문 binding을 재검증한다.
- 계정별 sharedCorrectionRelease marker는 승인 목록 순서대로만 진행한다. 학습 중/미전송 은행/은행 충돌을 미루고 계정 변경·오프라인을 기다림 전후 재확인한다.

## 앱 실행·복구

순경 원문의 공백 정정에는 빈출 연결의 버전·fingerprint·해설 레코드 참조도 함께 이행한다. 분류명·별칭·단원·연결 수와 출제 순위는 유지한다. 기존 승인본과 정확한 canonical SHA가 같은 가져오기만 검수된 후속 SHA로 연결을 갱신하며, 이전 저장 값은 같은 로컬 거래 안에서 별도 보존한다. 개인 수정으로 SHA가 달라진 자료는 바꾸지 않는다. 이전 클라우드 사본이나 로컬 가져오기가 나중에 도착해도 이미 갱신한 연결을 되돌리지 않는다.

CloudController.sync가 원격 은행 수신 후 정정 경로를 호출한다. 해설을 먼저 추가하고 은행/marker를 같은 계정 저장 CAS로 확정하며 은행 변경은 outbox1건으로 전달한다. 실제 세션/응답/표시/설정을 바꾸지 않는다.

해설과 문제 DB를 하나의 거래라고 주장하지 않는다. 해설 추가 뒤 은행 저장이 실패하면 기존 은행/기록/marker가 그대로이고 새 해설은 잠시 stale일 수 있다. 재시도는 같은 자료를 재사용한다. 은행을 먼저 받은 다른 기기도 과거/신규 archive를 이어 받는다.

운영 복구는 기존 root pointer의 검증된 이전본 복원 또는 exact hash 비활성으로 추가 수신을 막는 것이다. 이미 설치된 버전은 자동 다운그레이드되지 않는다. 개인 기록/문제/해설을 삭제하거나 낮은 버전으로 강제 덮어쓰지 않는다. 내용 원복은 새 단조 버전과 충돌하지 않는 결합 ID를 독립 검수한 전진 정정으로 준비한다.

## 최소 운영 승인

정책을 바꾸기 전 로컬 반입/렌더/저장·복습/빈출/모의 수신/공개 build 제외/코드 CI 검증을 할 수 있다. 기본 기존 경로로 운영하려면 최종 검수 뒤 코드의 정식 Pages 배포와 비공개 불변 두 파일 업로드/기존 root pointer 활성화 승인이 필요하다. 새 읽기 정책·새 계정·새 관리자 키 발급은 이 설계의 선행 조건이 아니다. 실제 기존 운영 권한의 확인과 별도 시험 계정/기기 인증 다운로드는 실제 세션에서 확인한다.

이전 별도 corrections 경로는 options.channel=separate로만 선택할 수 있는 대안이다. 이 경우에만 한정 읽기 정책 변경이 필요하다. 제안 SQL은 docs/proposals/OPTIONAL_separate_correction_paths.sql과 OPTIONAL_separate_correction_rls_tests.sql로 이동했다. 자동 migration 대상과 기본 운영 변경안에서 제외했으며 서버에 적용하지 않았다.
