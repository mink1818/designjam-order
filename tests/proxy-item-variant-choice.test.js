const fs=require('fs');
const assert=require('assert');
const proxy=fs.readFileSync('js/proxy-order.js','utf8');
const html=fs.readFileSync('proxy-order.html','utf8');

assert.match(proxy,/function resolveProxyItem\(value\)/,'품번 후보 판별 함수가 있어야 합니다.');
assert.match(proxy,/data-smart-item-choice=/,'붙여넣기 분석 결과에 품번 종류 선택란이 있어야 합니다.');
assert.match(proxy,/종류를 선택하세요/,'붙여넣기 후보를 일반 품번으로 자동 확정하면 안 됩니다.');
assert.match(proxy,/품번의 일반·아동·무지 종류를 먼저 선택해주세요/,'종류를 고르지 않은 붙여넣기 주문은 적용을 막아야 합니다.');
assert.match(proxy,/const resolution=resolveProxyItem\(requested\)/,'수기 품번 확정도 후보 판별을 사용해야 합니다.');
assert.match(proxy,/resolution\.candidates\.length>1\)found=await chooseProxyItem/,'기본·A·M 후보가 여러 개면 선택창을 열어야 합니다.');
assert.doesNotMatch(proxy,/const syncPrice=\(\)=>\{const input=row\.querySelector\('\.proxy-item'\);const found=findItem/,'수기 품번을 첫 번째 정확 일치값으로 즉시 확정하면 안 됩니다.');
assert.match(html,/proxy-order\.js\?v=68100/,'대신주문 스크립트 캐시 버전을 갱신해야 합니다.');

console.log('proxy item variant choice tests passed');
