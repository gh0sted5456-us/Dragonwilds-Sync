plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.dragonwilds.sync.companion"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.dragonwilds.sync.companion"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = "0.5.41"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Signed with Android debug key if no custom release keystore is provided in CI
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

// Keep a single source of truth: copy the Desktop Mobile PWA UI directly into Android assets
val syncCompanionUi by tasks.registering(Copy::class) {
    from(file("../../app-tauri/src-tauri/mobile-pwa/index.html"))
    into(file("src/main/assets"))
}

tasks.named("preBuild") {
    dependsOn(syncCompanionUi)
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.security:security-crypto:1.1.0-alpha06")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
}
