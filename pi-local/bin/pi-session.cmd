@ECHO OFF
SETLOCAL
node "%USERPROFILE%\.pi\local\tools\pi-session.mjs" %*
EXIT /B %ERRORLEVEL%
