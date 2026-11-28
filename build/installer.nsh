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
  !ifdef BUILD_UNINSTALLER
    ShowUninstDetails hide
    LangString DsakikoUninstallTitle 1033 "Uninstall options"
    LangString DsakikoUninstallTitle 2052 "卸载选项"
    LangString DsakikoUninstallSubtitle 1033 "Choose whether to keep your data for a future installation."
    LangString DsakikoUninstallSubtitle 2052 "选择是否保留数据，以便重新安装后继续使用。"
    LangString DsakikoRemoveDataLabel 1033 "Also delete app data, resource library and cache"
    LangString DsakikoRemoveDataLabel 2052 "同时删除应用数据、资源库和缓存"
    LangString DsakikoRemoveDataDescription 1033 "This permanently deletes chat history, settings and downloaded resources from these folders:"
    LangString DsakikoRemoveDataDescription 2052 "勾选后，以下目录中的聊天记录、设置和已下载资源将被永久删除。"
    LangString DsakikoDataDirectoryRemaining 1033 "Could not completely remove:"
    LangString DsakikoDataDirectoryRemaining 2052 "未能完整删除目录"
    LangString DsakikoDataRemovalWarning 1033 "Some data could not be deleted. See the uninstall details for the folders that remain."
    LangString DsakikoDataRemovalWarning 2052 "部分数据未能删除。请在卸载详情中查看剩余目录。"
  !else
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

!ifdef BUILD_UNINSTALLER
  !include LogicLib.nsh
  !include FileFunc.nsh

  Var DsakikoRemoveDataInput
  Var DsakikoRemoveData
  Var DsakikoDataRemovalFailed

  !macro customUnWelcomePage
    UninstPage custom un.DsakikoShowOptions un.DsakikoSaveOptions

    Function un.DsakikoShowOptions
      ${If} ${isUpdated}
        Abort
      ${EndIf}

      !insertmacro MUI_HEADER_TEXT "$(DsakikoUninstallTitle)" "$(DsakikoUninstallSubtitle)"
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        SetErrorLevel 2
        Quit
      ${EndIf}

      ${NSD_CreateCheckbox} 0u 8u 100% 16u "$(DsakikoRemoveDataLabel)"
      Pop $DsakikoRemoveDataInput
      ${NSD_SetState} $DsakikoRemoveDataInput $DsakikoRemoveData

      ${NSD_CreateLabel} 0u 30u 100% 24u "$(DsakikoRemoveDataDescription)"
      Pop $0
      ${NSD_CreateText} 0u 58u 100% 14u "$LOCALAPPDATA\D_Sakiko\core-v1"
      Pop $0
      SendMessage $0 ${EM_SETREADONLY} 1 0
      ${NSD_CreateText} 0u 78u 100% 14u "$DsakikoRoot\library"
      Pop $0
      SendMessage $0 ${EM_SETREADONLY} 1 0
      ${NSD_CreateText} 0u 98u 100% 14u "$DsakikoRoot\cache"
      Pop $0
      SendMessage $0 ${EM_SETREADONLY} 1 0

      GetDlgItem $0 $HWNDPARENT 1
      SendMessage $0 ${WM_SETTEXT} 0 "STR:$(^UninstallBtn)"
      nsDialogs::Show
    FunctionEnd

    Function un.DsakikoSaveOptions
      ${NSD_GetState} $DsakikoRemoveDataInput $DsakikoRemoveData
    FunctionEnd
  !macroend

  Function un.DsakikoRemoveDataTree
    Exch $0
    Push $1
    Push $2

    System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
    ${If} $1 != -1
      IntOp $2 $1 & 0x10
      ${If} $2 != 0
        # NSIS 的递归删除会进入目录联接点。只枚举普通目录，链接本身用 RemoveDirectory 移除。
        IntOp $2 $1 & 0x400
        ${If} $2 == 0
          FindFirst $1 $2 "$0\*"
          ${While} $2 != ""
            ${If} $2 != "."
            ${AndIf} $2 != ".."
              Push "$0\$2"
              Call un.DsakikoRemoveDataTree
            ${EndIf}
            FindNext $1 $2
          ${EndWhile}
          FindClose $1
        ${EndIf}
        System::Call 'kernel32::RemoveDirectoryW(w r0)'
      ${Else}
        Delete "$0"
      ${EndIf}
    ${EndIf}

    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  Function un.DsakikoRemoveDataDirectory
    Pop $0
    ${GetParent} "$0" $1
    # 安装总目录或 D_Sakiko 被重定向后，不在重定向目标内清理数据。
    System::Call 'kernel32::GetFileAttributesW(w r1) i.r2'
    IntOp $2 $2 & 0x400
    ${If} $2 == 0
      System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
      IntOp $2 $1 & 0x10
      ${If} $1 != -1
      ${AndIf} $2 != 0
        Push $0
        Call un.DsakikoRemoveDataTree
      ${EndIf}
    ${EndIf}

    System::Call 'kernel32::GetFileAttributesW(w r0) i.r1 ?e'
    Pop $2
    ${If} $1 == -1
      ${If} $2 == 2
      ${OrIf} $2 == 3
        Return
      ${EndIf}
    ${EndIf}
    DetailPrint "$(DsakikoDataDirectoryRemaining) $0"
    StrCpy $DsakikoDataRemovalFailed "1"
  FunctionEnd
!endif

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
  StrCpy $DsakikoRemoveData "${BST_UNCHECKED}"
!macroend

!macro DsakikoRemoveLink REGISTRY_VALUE LINK
  ReadRegDWORD $0 HKCU "${INSTALL_REGISTRY_KEY}" "${REGISTRY_VALUE}"
  ${If} $0 == "1"
    Delete "${LINK}"
  ${EndIf}
!macroend

!macro customUnInstall
  ${If} $DsakikoRemoveData == "${BST_CHECKED}"
  ${AndIfNot} ${isUpdated}
    Push "$LOCALAPPDATA\D_Sakiko\core-v1"
    Call un.DsakikoRemoveDataDirectory
    Push "$DsakikoRoot\library"
    Call un.DsakikoRemoveDataDirectory
    Push "$DsakikoRoot\cache"
    Call un.DsakikoRemoveDataDirectory
    ${If} $DsakikoDataRemovalFailed == "1"
      SetDetailsView show
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(DsakikoDataRemovalWarning)"
    ${EndIf}
    ClearErrors
  ${EndIf}

  ${IfNot} ${isKeepShortcuts}
    !insertmacro DsakikoRemoveLink DsakikoRootLink "$DsakikoRoot\${SHORTCUT_NAME}.lnk"
    !insertmacro DsakikoRemoveLink DsakikoDesktopLink "$oldDesktopLink"
    !insertmacro DsakikoRemoveLink DsakikoMenuLink "$oldStartMenuLink"
  ${EndIf}
!macroend
