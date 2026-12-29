; Instalador por usuario (sin permisos de administrador) con limpieza de versiones anteriores.
;
; 1) customInit: la versión 1.19.0 se instaló en %LOCALAPPDATA%\Programs\@gdo-pdfdesktop
;    (nombre del paquete npm). Las instalaciones nuevas o existentes pasan a la carpeta
;    limpia "GDO PDF" de %LOCALAPPDATA%\Programs; el instalador desinstala antes la copia
;    antigua por usuario gracias al registro HKCU.
; 2) customInstall: retira accesos directos públicos de instalaciones antiguas para todos
;    los usuarios, restos de la carpeta con nombre de paquete y, si hubiera permisos, la
;    copia antigua de Program Files y su entrada de desinstalación de máquina. Nunca se
;    pide elevación (UAC): lo que Windows proteja se ignora sin mostrar errores.
!macro customInit
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\@gdo-pdfdesktop" gdoLegacyInstallDir
  Goto gdoLegacyInstallDirDone
  gdoLegacyInstallDir:
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\GDO PDF"
  gdoLegacyInstallDirDone:
!macroend

!macro customInstall
  SetShellVarContext all
  Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
  Delete "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
  SetShellVarContext current

  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\@gdo-pdfdesktop" gdoSkipLegacyDirCleanup
  RMDir /r "$LOCALAPPDATA\Programs\@gdo-pdfdesktop"
  gdoSkipLegacyDirCleanup:

  ClearErrors
  RMDir /r "$PROGRAMFILES64\GDO PDF"
  RMDir /r "$PROGRAMFILES\GDO PDF"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
  DeleteRegKey HKLM "Software\${APP_GUID}"
  ClearErrors
!macroend
