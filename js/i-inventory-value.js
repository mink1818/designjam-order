document.addEventListener('DOMContentLoaded',()=>{
  const $=id=>document.getElementById(id);
  const dialog=$('iInventoryValueDialog'),summary=$('iInventoryValueSummary');
  const rows=$('iInventoryValueRows'),sort=$('iInventoryValueSort'),direction=$('iInventoryValueDirection');
  const print=$('iInventoryValuePrint');
  const number=value=>Number(value).toLocaleString('ko-KR',{maximumFractionDigits:2});
  let snapshot=null,loading=false;
  const summaryLines=data=>[
    ['총 재고금액',number(data.total)+'원'],['전체 품번',number(data.sku_count)+'개'],
    ['현재고',number(data.stock_dozen)+'죽 / 낱개 '+number(data.stock_pieces)+'개'],
    ['단가 미확인(재고 있음)',number(data.missing)+'품번'],
    ['조회 시각',new Date(data.checked_at).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})]
  ];
  function render(){
    if(!snapshot)return;
    const key=sort.value,sign=Number(direction.value);
    const itemOrder=(a,b)=>String(a.item_number).localeCompare(String(b.item_number),'ko',{numeric:true});
    const sorted=[...snapshot.rows].sort((a,b)=>{
      if(key==='item_number')return sign*itemOrder(a,b);
      if(a[key]==null||b[key]==null)return (a[key]==null)-(b[key]==null)||itemOrder(a,b);
      return sign*(Number(a[key])-Number(b[key]))||itemOrder(a,b);
    });
    rows.replaceChildren();
    if(!sorted.length){const cell=rows.insertRow().insertCell();cell.colSpan=4;cell.textContent='조회된 품번이 없습니다.';}
    for(const row of sorted){
      const tr=rows.insertRow(),pack=row.unit_size===10;
      for(const value of [row.item_number,number(row.quantity)+(pack?'개':'죽'),row.price==null?'미확인':number(row.price)+'원/'+(pack?'10개':'죽'),row.amount==null?'합계 제외':number(row.amount)+'원'])tr.insertCell().textContent=value;
    }
  }
  $('iInventoryValueOpen').onclick=async()=>{
    dialog.showModal();
    if(loading)return;
    loading=true;snapshot=null;print.disabled=true;rows.replaceChildren();summary.textContent='조회 중…';
    try{
      const {data,error}=await supabaseClient.rpc('get_i_inventory_value',{p_page:0});
      if(error)throw error;
      if(!Array.isArray(data?.rows)||data.rows.length!==Number(data.sku_count))throw new Error();
      snapshot=data;
      summary.replaceChildren(...summaryLines(data).map(([label,value])=>{
        const wrapper=document.createElement('div'),title=document.createElement('strong');
        title.textContent=value;wrapper.append(label,document.createElement('br'),title);return wrapper;
      }));
      render();print.disabled=false;
    }catch(error){summary.textContent=error?.code==='42501'?'조회 권한이 없습니다.':'전체 목록을 불러오지 못했습니다. 최신 SQL 적용 여부를 확인해 주세요.';}
    finally{loading=false;}
  };
  sort.onchange=direction.onchange=render;
  print.onclick=()=>{
    if(!snapshot)return;
    const popup=window.open('','_blank');
    if(!popup)return alert('인쇄 창이 차단되었습니다. 이 사이트의 팝업을 허용해 주세요.');
    popup.opener=null;
    const doc=popup.document;
    doc.title='I창고 재고금액';
    const style=doc.createElement('style');
    style.textContent='@page{margin:12mm}body{font:12pt sans-serif;color:#111}table{width:100%;border-collapse:collapse}thead{display:table-header-group}tr{break-inside:avoid}th,td{border:1px solid #888;padding:5px;text-align:left}th{background:#eee}';
    doc.head.append(style);
    const title=doc.createElement('h1');title.textContent=$('iInventoryValueTitle').textContent;
    const totals=doc.createElement('p');totals.textContent=summaryLines(snapshot).map(pair=>pair.join(': ')).join(' · ');
    doc.body.append(title,totals,doc.importNode($('iInventoryValueTable'),true));
    popup.focus();popup.print();
  };
});
