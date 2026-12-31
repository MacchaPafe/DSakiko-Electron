import java.util.Properties

plugins { id("com.android.application") version "9.5.3" }

val web = tasks.register<Exec>("bundleFrontend") {
    workingDir(rootProject.file(".."))
    commandLine(if (System.getProperty("os.name").startsWith("Windows")) "pnpm.cmd" else "pnpm", "build:android")
    inputs.files(listOf("src/renderer", "src/shared", "vite.android.config.js", "pnpm-lock.yaml", "package.json").map { rootProject.file("../$it") })
        .withPathSensitivity(PathSensitivity.RELATIVE)
    outputs.dir(rootProject.file("../out/android"))
}
val releaseInfo = Properties().apply { rootProject.file("version.properties").inputStream().use { load(it) } }
val verificationKey = providers.environmentVariable("ANDROID_INDEX_PUBLIC_KEY").orElse("").get()
require(verificationKey.matches(Regex("[a-zA-Z0-9+/=]*")))
val signingFile = providers.environmentVariable("ANDROID_SIGNING_FILE").orNull
android {
    namespace = "org.dsakiko.android"
    compileSdk = 37
    buildToolsVersion = "37.0.0"
    defaultConfig {
        applicationId = "org.dsakiko.android"
        minSdk = 29
        targetSdk = 37
        versionCode = (System.getenv("ANDROID_VERSION_CODE") ?: releaseInfo.getProperty("versionCode")).toInt()
        versionName = System.getenv("ANDROID_VERSION_NAME") ?: releaseInfo.getProperty("versionName")
        buildConfigField("String", "INDEX_KEY", "\"" + verificationKey + "\"")
    }
    signingConfigs {
        if (signingFile != null) create("distribution") {
            require(verificationKey.isNotEmpty())
            storeFile = file(signingFile)
            storePassword = System.getenv("ANDROID_STORE_PASSWORD")
            keyAlias = System.getenv("ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
        }
    }
    buildTypes {
        debug { applicationIdSuffix = ".debug" }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            if (signingFile != null) signingConfig = signingConfigs.getByName("distribution")
        }
    }
    buildFeatures { buildConfig = true }
    sourceSets["main"].assets.srcDir(rootProject.file("../out/android"))
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
tasks.named("preBuild").configure { dependsOn(web) }

dependencies {
    // 扫码依赖间接带入旧版 Fragment，统一到支持 Activity Result 的版本。
    implementation("androidx.fragment:fragment:1.8.9")
    implementation("androidx.activity:activity-ktx:1.12.3")
    implementation("androidx.webkit:webkit:1.15.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    implementation("com.google.zxing:core:3.5.4")
    for (module in listOf("camera-camera2", "camera-lifecycle", "camera-view"))
        implementation("androidx.camera:$module:1.5.3")
    testImplementation("junit:junit:4.13.2")
}
