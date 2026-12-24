CREATE TABLE `loja_log` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `nota` VARCHAR(10),
  `quem` INT,
  CONSTRAINT `loja_log_quem` FOREIGN KEY (`quem`) REFERENCES `sem_definicao` (`id`) ON DELETE CASCADE
);
