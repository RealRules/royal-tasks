<?php
// For PHPStan only: the constants src/bootstrap.php defines at run time
// (from config.php or the environment), with values of the right type, so
// the analysis knows them without loading a configuration or a database.
// Never loaded by the app.
declare(strict_types=1);

define('RK_SRC_DIR', __DIR__ . '/../src');
define('RK_ROOT', __DIR__ . '/..');
define('RK_UPLOAD_DIR', __DIR__ . '/../uploads');
define('RK_PUBLIC_DIR', __DIR__ . '/..');
define('RK_TRUST_PROXY', false);
define('RK_TRUSTED_PROXIES', 1);
define('RK_CONFIG_PATH', __DIR__ . '/../config.php');
define('RK_MAIL_CONFIG', []);
define('RK_DB_CONFIG', ['host' => 'localhost', 'port' => 3306, 'name' => 'kanban', 'user' => 'kanban', 'pass' => '', 'prefix' => 'rk_']);
define('BS_WEB', false);
