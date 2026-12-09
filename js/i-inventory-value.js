document.addEventListener('DOMContentLoaded',async()=>{
  const $=id=>document.getElementById(id);
  const open=$('iInventoryValueOpen'),dialog=$('iInventoryValueDialog');
  const summary=$('iInventoryValueSummary'),rows=$('iInventoryValueRows');
  const prev=$('iInventoryValuePrev'),next=$('iInventoryValueNext'),pageLabel=$('iInventoryValuePage');
  const number=value=>Number(value).toLocaleString('ko-KR',{maximumFractionDigits:2});
  let page=1,loading=false;
  async function load(requested){
    if(loading)return;
    loading=true;prev.disabled=next.disabled=true;
    rows.replaceChildren();pageLabel.textContent='';summary.textContent='조회 중…';
    try{
      const {data,error}=await supabaseClient.rpc('get_i_inventory_value',{p_page:requested});
      if(error||!data)throw error||new Error();
      const pages=Math.max(1,Math.ceil(data.sku_count/50));
      if(requested>pages){loading=false;return load(pages);}
      page=requested;
      summary.textContent=`합계 ${number(data.total)}원 · ${number(data.sku_count)}품번 · ${number(data.stock_dozen)}죽 / 낱개 ${number(data.stock_pieces)}개 · 단가 미확인(재고 있음) ${number(data.missing)}품번 · ${new Date(data.checked_at).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})}`;
      for(const row of data.rows){
        const tr=rows.insertRow(),pack=row.unit_size===10;
        for(const value of [row.item_number,number(row.quantity)+(pack?'개':'죽'),row.price==null?'미확인':number(row.price)+'원/'+(pack?'10개':'죽'),row.amount==null?'합계 제외':number(row.amount)+'원'])tr.insertCell().textContent=value;
      }
      pageLabel.textContent=`${page} / ${pages}`;
      prev.disabled=page<=1;next.disabled=page>=pages;
    }catch(error){summary.textContent=error?.code==='42501'?'조회 권한이 없습니다.':'재고금액 조회 실패. SQL 적용 여부를 확인한 뒤 다시 열어주세요.';}
    finally{loading=false;}
  }
  open.onclick=()=>{dialog.showModal();void load(1);};
  prev.onclick=()=>void load(page-1);
  next.onclick=()=>void load(page+1);
});
