-- Reversión manual: ejecutar como postgres (dueño de los objetos). Recupera la tabla vacía;
-- las filas caducadas que descartó 0067 no vuelven.
begin;
create table autenticacion.verificaciones (
  id uuid default pg_catalog.gen_random_uuid() not null,
  identificador text not null,
  valor text not null,
  expira_en timestamptz not null,
  creado_en timestamptz default current_timestamp not null,
  actualizado_en timestamptz default current_timestamp not null,
  constraint verificaciones_pkey primary key (id)
);
create index verificaciones_identificador_idx on autenticacion.verificaciones (identificador);
grant select, insert, update, delete on autenticacion.verificaciones to notesia_app;
delete from public.migraciones where version = '0067_quitar_verificaciones.sql';
commit;
