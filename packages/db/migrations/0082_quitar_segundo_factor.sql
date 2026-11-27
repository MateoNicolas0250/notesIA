-- Retira el segundo factor: al panel se entra con correo y contraseña.
-- - El secreto y los códigos de respaldo solo servían para ese paso: no se copian a ningún sitio.
-- - El panel sigue exigiendo una sesión posterior a la asignación del rol.
-- Aplicar con la API y el worker detenidos, como hace el lanzador local: el código anterior
-- consulta estas columnas.
lock table autenticacion.usuarios in access exclusive mode;

drop trigger usuarios_segundo_factor_activado on autenticacion.usuarios;
drop function autenticacion.registrar_activacion_segundo_factor();
drop table autenticacion.segundos_factores;
alter table autenticacion.usuarios
  drop column segundo_factor_habilitado,
  drop column segundo_factor_activado_en;
