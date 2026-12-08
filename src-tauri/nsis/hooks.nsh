; Kin Notch installer hooks.
; Uninstall also removes the start-at-login entry the app writes (HKCU Run key).
!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Kin Notch"
!macroend
