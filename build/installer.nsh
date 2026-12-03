; Secure Network inbound HTTPS rule. Only an elevated installer may touch the firewall: unelevated
; netsh can hang the install, and Settings offers an elevated one-time fix. Rules are removed by name only.

!macro customInstall
  ${If} ${UAC_IsAdmin}
    nsExec::Exec /TIMEOUT=15000 'netsh advfirewall firewall delete rule name="FloCafe Secure Network"'
    Pop $0
    nsExec::Exec /TIMEOUT=15000 'netsh advfirewall firewall add rule name="FloCafe Secure Network" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" protocol=TCP localport=443,3441-3470 profile=private remoteip=localsubnet enable=yes'
    Pop $0
  ${EndIf}
!macroend

!macro customUnInstall
  ${If} ${UAC_IsAdmin}
    nsExec::Exec /TIMEOUT=15000 'netsh advfirewall firewall delete rule name="FloCafe Secure Network"'
    Pop $0
  ${EndIf}
!macroend
