#include <stdarg.h>
#include <stdio.h>

extern void csmSetLogFunction(void (*log)(const char *));
__attribute__((import_module("env"), import_name("log")))
extern void forwardLog(const char *message);

void initLogging(void) {
    csmSetLogFunction(forwardLog);
}

// Emscripten 的整数格式输出也转交给宿主，避免给浏览器中的实例开放文件系统。
FILE *const stdout;
int fiprintf(FILE *stream, const char *format, ...) {
    char text[1024];
    va_list args;
    va_start(args, format);
    int result = vsnprintf(text, sizeof(text), format, args);
    va_end(args);
    if (result >= 0) forwardLog(text);
    return result;
}
