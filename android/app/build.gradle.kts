plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "com.ojaishowtimes.app"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.ojaishowtimes.app"
        minSdk = 26
        targetSdk = 37
        versionCode = 1
        versionName = "1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    testOptions {
        unitTests.all {
            // The feed fixtures shared with the build (src/) and iOS tests (test/fixtures/feed/README.md).
            val feedFixtures = rootProject.file("../test/fixtures/feed")
            it.systemProperty("feedFixtures", feedFixtures.absolutePath)
            // So editing cases.json (or a new schedule.v1.json) reruns the tests instead of counting them as up to date.
            it.inputs.dir(feedFixtures).withPathSensitivity(PathSensitivity.RELATIVE)
            val strings = file("src/main/res/values/strings.xml")
            it.systemProperty("strings", strings.absolutePath)
            it.inputs.file(strings).withPathSensitivity(PathSensitivity.RELATIVE)
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.browser)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    implementation(libs.compose.icons.extended)
    implementation(libs.coil.compose)
    implementation(libs.coil.network)
    implementation(libs.okhttp)
    implementation(libs.coroutines.android)
    implementation(libs.glance.appwidget)
    implementation(libs.work.runtime)
    debugImplementation(libs.compose.ui.tooling)
    testImplementation(libs.junit)
    testImplementation(libs.org.json)
}
