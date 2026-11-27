-- Better Auth guarda las verificaciones cifradas en autenticacion.almacen_seguro
-- (verification.storeInDatabase: false), así que esta tabla no se usa. Si tuviera filas sin
-- caducar, alguien más escribió en ella: la migración se detiene en lugar de borrarlas.
lock table autenticacion.verificaciones in access exclusive mode;

do $$
begin
  if exists (select 1 from autenticacion.verificaciones where expira_en > now()) then
    raise exception '0067 refused: autenticacion.verificaciones has unexpired rows';
  end if;
end $$;

drop table autenticacion.verificaciones;
