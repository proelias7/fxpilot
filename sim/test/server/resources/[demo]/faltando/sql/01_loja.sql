CREATE TABLE IF NOT EXISTS `loja` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `item` VARCHAR(50) NOT NULL,
  `dono` INT(11) DEFAULT NULL,
  CONSTRAINT `loja_dono` FOREIGN KEY (`dono`) REFERENCES `contas` (`id`) ON DELETE CASCADE
);
INSERT INTO `loja` (`item`, `dono`) VALUES ('pão', 1);
