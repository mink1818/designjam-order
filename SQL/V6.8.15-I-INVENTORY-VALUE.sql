begin;
create or replace function public.get_i_inventory_value(p_page integer default 1)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if not exists (select 1 from public.customers c where c.id = auth.uid()
    and c.is_admin is true and c.blocked is not true
    and c.admin_role in ('admin','developer_admin')) then
    raise exception '관리자만 조회할 수 있습니다.' using errcode = '42501';
  end if;
  with stock as (
    select i.item_number, i.quantity,
      case when upper(regexp_replace(i.item_number,'^[Ii][_-]?','')) in ('8881','8882') then 10 else 1 end as unit_size,
      case when g.price > 0 then g.price::numeric end as price
    from public.inventory_items i
    left join public.product_groups g on g.id=i.product_group_id
    where case when upper(trim(i.warehouse_code)) in ('S','B','I')
      then upper(trim(i.warehouse_code))='I' else upper(trim(i.item_number)) ~ '^I([0-9]|[-_])' end
  ), valued as (
    select *, quantity::numeric / unit_size * price as amount from stock
  )
  select jsonb_build_object(
    'total',coalesce(sum(amount),0),'sku_count',count(*),
    'stock_dozen',coalesce(sum(quantity) filter(where unit_size=1),0),
    'stock_pieces',coalesce(sum(quantity) filter(where unit_size=10),0),
    'missing',count(*) filter(where price is null and quantity>0),
    'checked_at',statement_timestamp(),
    'rows',coalesce((select jsonb_agg(to_jsonb(p) order by p.item_number) from
      (select * from valued order by item_number limit (case when p_page=0 then null else 50 end) offset ((greatest(1,coalesce(p_page,1))::bigint-1)*50)) p),'[]'::jsonb)
  ) into result from valued;
  return result;
end;
$$;
revoke all on function public.get_i_inventory_value(integer) from public, anon;
grant execute on function public.get_i_inventory_value(integer) to authenticated;
commit;
