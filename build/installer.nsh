; Keep assisted directory selection while restricting this release to the
; current Windows account. No user data cleanup belongs in the installer.
!macro preInit
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/allusers" $R1
  ${IfNot} ${Errors}
    MessageBox MB_OK "InkNote supports installation for the current user only." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro customInit
  !insertmacro setInstallModePerUser
!macroend

!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
  StrCpy $isForceMachineInstall "0"
!macroend
