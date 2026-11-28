Var DsakikoRoot
Var DsakikoRegisteredApp
!ifndef BUILD_UNINSTALLER
  Var DsakikoPathError
  Var DsakikoRootLink
  Var DsakikoDesktopLink
  Var DsakikoMenuLink
!endif

!macro customInstallMode
  # 安装范围固定为当前用户，避免把运行时数据放到其他账户不可写的位置。
  Abort
!macroend

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    LangString DsakikoInstallTitle 1033 "Installation options"
    LangString DsakikoInstallTitle 2052 "安装选项"
    LangString DsakikoInstallSubtitle 1033 "Choose a folder for the program, resource library and cache."
    LangString DsakikoInstallSubtitle 2052 "选择程序、资源库和缓存所在的总目录。"
    LangString DsakikoLocation 1033 "Installation folder"
    LangString DsakikoLocation 2052 "安装位置"
    LangString DsakikoBrowse 1033 "Browse..."
    LangString DsakikoBrowse 2052 "浏览…"
    LangString DsakikoDesktop 1033 "Create a desktop shortcut"
    LangString DsakikoDesktop 2052 "创建桌面快捷方式"
    LangString DsakikoStartMenu 1033 "Create a Start menu shortcut"
    LangString DsakikoStartMenu 2052 "创建开始菜单快捷方式"
    LangString DsakikoInvalidFolder 1033 "Choose a folder rather than the root of a drive."
    LangString DsakikoInvalidFolder 2052 "请选择一个文件夹。"
    LangString DsakikoFolderTaken 1033 "This folder already contains an app item. Choose another folder."
    LangString DsakikoFolderTaken 2052 "所选目录下已存在名为 app 的文件或文件夹，请选择其他位置。"
    LangString DsakikoFolderNotWritable 1033 "This folder is not writable. Choose another folder."
    LangString DsakikoFolderNotWritable 2052 "无法写入所选目录，请选择其他位置。"
    LangString DsakikoUpdateLocationMissing 1033 "The installation folder could not be identified. Run the installer to install the app."
    LangString DsakikoUpdateLocationMissing 2052 "找不到可以更新的安装目录，请运行安装程序安装应用。"
  !endif
!macroend

!macro DsakikoCheckWritableDirectory DIRECTORY
  ClearErrors
  CreateDirectory "${DIRECTORY}"
  ${If} ${Errors}
    Return
  ${EndIf}
  GetTempFileName $0 "${DIRECTORY}"
  ${If} ${Errors}
    Return
  ${EndIf}
  Delete "$0"
!macroend

!macro customPageAfterChangeDir
  Var DsakikoLocationInput
  Var DsakikoDesktopInput
  Var DsakikoMenuInput

  Page custom DsakikoShowOptions DsakikoSaveOptions

  Function DsakikoShowOptions
    ${If} $DsakikoRegisteredApp != ""
      Abort
    ${EndIf}

    !insertmacro MUI_HEADER_TEXT "$(DsakikoInstallTitle)" "$(DsakikoInstallSubtitle)"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      SetErrorLevel 2
      Quit
    ${EndIf}

    ${NSD_CreateLabel} 0u 8u 100% 12u "$(DsakikoLocation)"
    Pop $0
    ${NSD_CreateDirRequest} 0u 24u 75% 14u "$DsakikoRoot"
    Pop $DsakikoLocationInput
    ${NSD_CreateBrowseButton} 78% 23u 22% 16u "$(DsakikoBrowse)"
    Pop $0
    ${NSD_OnClick} $0 DsakikoBrowseLocation

    ${NSD_CreateCheckbox} 0u 54u 100% 14u "$(DsakikoDesktop)"
    Pop $DsakikoDesktopInput
    ${NSD_SetState} $DsakikoDesktopInput $DsakikoDesktopLink
    ${NSD_CreateCheckbox} 0u 76u 100% 14u "$(DsakikoStartMenu)"
    Pop $DsakikoMenuInput
    ${NSD_SetState} $DsakikoMenuInput $DsakikoMenuLink

    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $0 ${WM_SETTEXT} 0 "STR:$(^InstallBtn)"
    nsDialogs::Show
  FunctionEnd

  Function DsakikoBrowseLocation
    Pop $0
    ${NSD_GetText} $DsakikoLocationInput $0
    nsDialogs::SelectFolderDialog "$(DsakikoLocation)" "$0"
    Pop $0
    ${If} $0 != error
      ${NSD_SetText} $DsakikoLocationInput "$0"
    ${EndIf}
  FunctionEnd

  Function DsakikoSaveOptions
    ${NSD_GetText} $DsakikoLocationInput $DsakikoRoot
    ${NSD_GetState} $DsakikoDesktopInput $DsakikoDesktopLink
    ${NSD_GetState} $DsakikoMenuInput $DsakikoMenuLink
    Call DsakikoApplyInstallRoot
    ${If} $DsakikoPathError != ""
      MessageBox MB_OK|MB_ICONEXCLAMATION "$DsakikoPathError"
      Abort
    ${EndIf}
  FunctionEnd

  Function DsakikoApplyInstallRoot
    StrCpy $DsakikoPathError "$(DsakikoInvalidFolder)"
    System::Call 'shlwapi::PathIsRelativeW(w "$DsakikoRoot") i.r0'
    ${If} $0 != 0
      Return
    ${EndIf}
    # NSIS 的 GetFullPathName 要求路径已存在。安装目录可能是用户刚输入的新目录。
    System::Call 'kernel32::GetFullPathNameW(w "$DsakikoRoot", i ${NSIS_MAX_STRLEN}, w .r1, p 0) i.r0'
    ${If} $0 == 0
    ${OrIf} $0 >= ${NSIS_MAX_STRLEN}
      Return
    ${EndIf}
    StrCpy $DsakikoRoot $1
    ${GetRoot} "$DsakikoRoot" $0
    ${If} $0 == ""
    ${OrIf} $DsakikoRoot == "$0"
    ${OrIf} $DsakikoRoot == "$0\"
      Return
    ${EndIf}
    StrCpy $1 $DsakikoRoot 1 -1
    ${If} $1 == "\"
      StrCpy $DsakikoRoot $DsakikoRoot -1
    ${EndIf}

    # 只接管新建的 app，避免覆盖所选目录中碰巧同名的文件或文件夹。
    StrCpy $INSTDIR "$DsakikoRoot\app"
    ${If} ${FileExists} "$INSTDIR"
      StrCpy $DsakikoPathError "$(DsakikoFolderTaken)"
      Return
    ${EndIf}

    # 资源库和缓存与 app 同级，程序以当前用户身份运行时也要能写入。
    StrCpy $DsakikoPathError "$(DsakikoFolderNotWritable)"
    !insertmacro DsakikoCheckWritableDirectory "$DsakikoRoot"
    !insertmacro DsakikoCheckWritableDirectory "$DsakikoRoot\library"
    !insertmacro DsakikoCheckWritableDirectory "$DsakikoRoot\cache"
    StrCpy $DsakikoPathError ""
  FunctionEnd
!macroend

!macro customInit
  !insertmacro setInstallModePerUser
  StrCpy $hasPerMachineInstallation "0"
  ReadRegStr $DsakikoRegisteredApp HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  StrCpy $DsakikoRootLink "0"
  StrCpy $DsakikoDesktopLink "${BST_UNCHECKED}"
  StrCpy $DsakikoMenuLink "${BST_CHECKED}"

  ${If} $DsakikoRegisteredApp != ""
    ${GetParent} "$DsakikoRegisteredApp" $DsakikoRoot
    ${If} "$DsakikoRoot\app" != "$DsakikoRegisteredApp"
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(DsakikoUpdateLocationMissing)" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
    StrCpy $INSTDIR $DsakikoRegisteredApp
    ReadRegDWORD $DsakikoRootLink HKCU "${INSTALL_REGISTRY_KEY}" DsakikoRootLink
    ReadRegDWORD $DsakikoDesktopLink HKCU "${INSTALL_REGISTRY_KEY}" DsakikoDesktopLink
    ReadRegDWORD $DsakikoMenuLink HKCU "${INSTALL_REGISTRY_KEY}" DsakikoMenuLink
  ${ElseIf} ${isUpdated}
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(DsakikoUpdateLocationMissing)" /SD IDOK
    SetErrorLevel 2
    Quit
  ${Else}
    !insertmacro GetDParameter $DsakikoRoot
    ${If} $DsakikoRoot == ""
      StrCpy $DsakikoRoot "$LOCALAPPDATA\Programs\D_Sakiko"
    ${EndIf}
    ${If} ${Silent}
      Call DsakikoApplyInstallRoot
      ${If} $DsakikoPathError != ""
        DetailPrint "$DsakikoPathError"
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
!macroend

!macro DsakikoCreateLink LINK CREATED
  StrCpy ${CREATED} "0"
  ${IfNot} ${FileExists} "${LINK}"
    ClearErrors
    CreateShortCut "${LINK}" "$appExe" "" "$appExe" 0
    ${IfNot} ${Errors}
      StrCpy ${CREATED} "1"
      WinShell::SetLnkAUMI "${LINK}" "${APP_ID}"
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstall
  # 快捷方式的工作目录取自 OUTDIR。升级保留用户已有的两种可选快捷方式状态。
  SetOutPath "$INSTDIR"
  ${IfNot} ${FileExists} "$DsakikoRoot\${SHORTCUT_NAME}.lnk"
    !insertmacro DsakikoCreateLink "$DsakikoRoot\${SHORTCUT_NAME}.lnk" $DsakikoRootLink
  ${EndIf}
  ${If} $DsakikoRegisteredApp == ""
    ${If} $DsakikoDesktopLink == "${BST_CHECKED}"
      !insertmacro DsakikoCreateLink "$newDesktopLink" $DsakikoDesktopLink
    ${EndIf}
    ${If} $DsakikoMenuLink == "${BST_CHECKED}"
      !insertmacro DsakikoCreateLink "$newStartMenuLink" $DsakikoMenuLink
    ${EndIf}
  ${EndIf}
  WriteRegDWORD HKCU "${INSTALL_REGISTRY_KEY}" DsakikoRootLink $DsakikoRootLink
  WriteRegDWORD HKCU "${INSTALL_REGISTRY_KEY}" DsakikoDesktopLink $DsakikoDesktopLink
  WriteRegDWORD HKCU "${INSTALL_REGISTRY_KEY}" DsakikoMenuLink $DsakikoMenuLink
  StrCpy $launchLink "$appExe"
!macroend

!macro customUnInit
  SetShellVarContext current
  # 默认卸载段会递归清理 INSTDIR，先确认它就是登记的 app 子目录。
  ReadRegStr $DsakikoRegisteredApp HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${GetParent} "$INSTDIR" $DsakikoRoot
  ${If} "$INSTDIR" != "$DsakikoRegisteredApp"
  ${OrIf} "$INSTDIR" != "$DsakikoRoot\app"
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro DsakikoRemoveLink REGISTRY_VALUE LINK
  ReadRegDWORD $0 HKCU "${INSTALL_REGISTRY_KEY}" "${REGISTRY_VALUE}"
  ${If} $0 == "1"
    Delete "${LINK}"
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isKeepShortcuts}
    !insertmacro DsakikoRemoveLink DsakikoRootLink "$DsakikoRoot\${SHORTCUT_NAME}.lnk"
    !insertmacro DsakikoRemoveLink DsakikoDesktopLink "$oldDesktopLink"
    !insertmacro DsakikoRemoveLink DsakikoMenuLink "$oldStartMenuLink"
  ${EndIf}
!macroend
