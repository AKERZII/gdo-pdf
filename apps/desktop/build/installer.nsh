; Instalador por usuario (sin permisos de administrador).
; Al actualizar desde versiones antiguas instaladas para todos los usuarios, retira los
; accesos directos públicos que apuntaban a la copia de Program Files. Si el usuario no
; tiene permisos para borrarlos, NSIS simplemente ignora el error.
!macro customInstall
  SetShellVarContext all
  Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
  Delete "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
  SetShellVarContext current
!macroend
